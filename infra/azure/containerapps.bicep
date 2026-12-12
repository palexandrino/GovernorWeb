// GovernorWeb — implantação no Azure Container Apps (recomendada)
//
// Base comum (rede, NAT, Key Vault, PostgreSQL privado, logs) + ambiente de Container Apps
// com o painel. Quando os coletores chegarem, eles entram como Container Apps Jobs neste
// mesmo ambiente. Os segredos são lidos do Key Vault pela identidade gerenciada.
//
// Uso (veja docs/implantacao-azure.md):
//   infra/azure/implantar.sh containerapps <resource-group>

targetScope = 'resourceGroup'

@description('Prefixo curto para os nomes dos recursos (3 a 10 letras minúsculas e números).')
@minLength(3)
@maxLength(10)
param prefixo string

@description('Região. Padrão: a do resource group.')
param local string = resourceGroup().location

@description('Imagem da aplicação, de preferência por digest (registro/governorweb@sha256:...).')
param imagem string

@description('false = só base e segredos (primeira etapa de infra/azure/implantar.sh, antes da migração).')
param implantarAplicacao bool = true

@description('Nome de um Azure Container Registry no mesmo resource group (opcional).')
param acrNome string = ''

@description('Login do administrador do PostgreSQL.')
param postgresAdminLogin string = 'gwadmin'

@secure()
@description('Senha do administrador do PostgreSQL.')
param postgresAdminSenha string

@secure()
@description('Senha da role governorweb_app. O deploy monta a DATABASE_URL no Key Vault com ela.')
param senhaApp string

@secure()
@description('Segredo do NextAuth (mínimo 32 caracteres). Gere com: openssl rand -base64 48')
param nextauthSecret string

@secure()
@description('Chave de 64 caracteres hexadecimais para cifrar os segredos TOTP. Gere com: openssl rand -hex 32')
param totpChave string

@description('Application (client) ID do app registration de login do painel.')
param entraClientId string

@description('Directory (tenant) ID do tenant que pode entrar no painel.')
param entraTenantId string

@secure()
@description('Client secret do app registration de login do painel.')
param entraClientSecret string

@description('Faixas de IP (CIDR) que podem acessar o painel. O painel nunca fica aberto para toda a internet.')
@minLength(1)
param ipsPermitidos array

import { nomeCofre } from 'modulos/base.bicep'

// O painel nunca abre para a internet inteira: o deploy falha se alguma faixa for /0.
var ipsAbertos = filter(ipsPermitidos, c => endsWith(trim(c), '/0') || trim(c) == '*' || toLower(trim(c)) == 'any')
var ipsValidados = empty(ipsAbertos)
  ? map(ipsPermitidos, c => trim(c))
  : fail('ipsPermitidos não pode liberar a internet inteira (faixa /0).')

var sufixo = uniqueString(resourceGroup().id, prefixo)
// Endereço do Key Vault calculado no início do deploy (o nome é determinístico).
var cofreUri = 'https://${nomeCofre(prefixo, sufixo)}${environment().suffixes.keyvaultDns}/'

// Identidade gerenciada da aplicação: criada aqui para ser conhecida no início do deploy.
resource identidade 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${prefixo}-id'
  location: local
}

module base 'modulos/base.bicep' = {
  name: 'governorweb-base'
  params: {
    prefixo: prefixo
    local: local
    // Ambiente com workload profiles: sub-rede delegada e saída pelo NAT Gateway (IP fixo).
    delegacaoAplicacao: 'Microsoft.App/environments'
    postgresAdminLogin: postgresAdminLogin
    postgresAdminSenha: postgresAdminSenha
    acrNome: acrNome
    identidadeNome: identidade.name
  }
}

module gravacaoSegredos 'modulos/segredos.bicep' = {
  name: 'governorweb-segredos'
  params: {
    cofreNome: base.outputs.cofreNome
    postgresHost: base.outputs.postgresHost
    senhaApp: senhaApp
    nextauthSecret: nextauthSecret
    totpChave: totpChave
    entraClientId: entraClientId
    entraTenantId: entraTenantId
    entraClientSecret: entraClientSecret
  }
}


// Ambiente com workload profiles (perfil Consumption): aceita sub-rede delegada e NAT Gateway.
// Logs vão pelo Azure Monitor (diagnostic settings), sem chave compartilhada do workspace.
resource ambiente 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: '${prefixo}-env'
  location: local
  properties: {
    vnetConfiguration: { infrastructureSubnetId: base.outputs.subnetAplicacaoId, internal: false }
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    appLogsConfiguration: { destination: 'azure-monitor' }
  }
}

resource diagnosticoAmbiente 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: 'para-log-analytics'
  scope: ambiente
  properties: {
    workspaceId: base.outputs.logsId
    logs: [{ categoryGroup: 'allLogs', enabled: true }]
    metrics: [{ category: 'AllMetrics', enabled: true }]
  }
}

// Segredos no Key Vault, gravados pelo módulo `segredos` a partir de parâmetros seguros.
var segredos = [
  { nome: 'database-url', variavel: 'DATABASE_URL' }
  { nome: 'nextauth-secret', variavel: 'NEXTAUTH_SECRET' }
  { nome: 'totp-encryption-key', variavel: 'TOTP_ENCRYPTION_KEY' }
  { nome: 'entra-client-id', variavel: 'ENTRA_CLIENT_ID' }
  { nome: 'entra-client-secret', variavel: 'ENTRA_CLIENT_SECRET' }
  { nome: 'entra-tenant-id', variavel: 'ENTRA_TENANT_ID' }
]

var nomeWeb = '${prefixo}-web'
var variaveisSegredo = [for s in segredos: { name: s.variavel, secretRef: s.nome }]

resource web 'Microsoft.App/containerApps@2024-03-01' = if (implantarAplicacao) {
  name: nomeWeb
  location: local
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identidade.id}': {} }
  }
  properties: {
    managedEnvironmentId: ambiente.id
    workloadProfileName: 'Consumption'
    configuration: {
      ingress: {
        external: true
        targetPort: 3000
        transport: 'http'
        allowInsecure: false
        ipSecurityRestrictions: [
          for (cidr, i) in ipsValidados: {
            name: 'permitido-${i}'
            action: 'Allow'
            ipAddressRange: cidr
          }
        ]
      }
      registries: empty(acrNome) ? [] : [{ server: base.outputs.acrServidor, identity: identidade.id }]
      secrets: [
        for s in segredos: {
          name: s.nome
          keyVaultUrl: '${cofreUri}secrets/${s.nome}'
          identity: identidade.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'web'
          image: imagem
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: concat(variaveisSegredo, [
            { name: 'NEXTAUTH_URL', value: 'https://${hostAplicacao}' }
          ])
        }
      ]
      // Uma réplica: o limite de tentativas do MFA fica em memória (exceção E4).
      scale: { minReplicas: 1, maxReplicas: 1 }
    }
  }
  dependsOn: [gravacaoSegredos]
}

var hostAplicacao = '${nomeWeb}.${ambiente.properties.defaultDomain}'

output urlAplicacao string = 'https://${hostAplicacao}'
output redirectUriEntra string = 'https://${hostAplicacao}/api/auth/callback/azure-ad'
output hostPostgres string = base.outputs.postgresHost
output nomeKeyVault string = base.outputs.cofreNome
output ipSaida string = base.outputs.ipSaida
