// GovernorWeb — implantação no Azure App Service (Web App for Containers)
//
// Mesma base comum (rede, NAT, Key Vault, PostgreSQL privado, logs) + plano Linux e
// Web App com a mesma imagem que o CI constrói e varre. Todo o tráfego de saída passa
// pela VNet (alcança o banco e o Key Vault privados) e sai para a internet pelo NAT Gateway.
//
// Uso (veja docs/implantacao-azure.md):
//   infra/azure/implantar.sh webapp <resource-group>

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

@description('SKU do plano. VNet Integration exige Basic (B1) ou superior.')
@allowed(['B1', 'B2', 'B3', 'S1', 'S2', 'S3', 'P0v3', 'P1v3', 'P2v3'])
param skuPlano string = 'B1'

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
    delegacaoAplicacao: 'Microsoft.Web/serverFarms'
    // Com todo o tráfego roteado pela VNet, a saída para a internet (login da Microsoft,
    // APIs dos tenants) precisa do NAT Gateway.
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
    // Web App: só a web. O coletor roda na variante Container Apps (containerapps.bicep).
    webPrincipalId: identidade.properties.principalId
    senhaApp: senhaApp
    nextauthSecret: nextauthSecret
    totpChave: totpChave
    entraClientId: entraClientId
    entraTenantId: entraTenantId
    entraClientSecret: entraClientSecret
  }
}


resource plano 'Microsoft.Web/serverfarms@2023-12-01' = if (implantarAplicacao) {
  name: '${prefixo}-plano'
  location: local
  kind: 'linux'
  sku: { name: skuPlano, capacity: 1 }
  properties: { reserved: true }
}

// Segredos no Key Vault, gravados pelo módulo `segredos` a partir de parâmetros seguros.
// Viram referências @Microsoft.KeyVault, resolvidas pela identidade gerenciada.
var segredos = [
  { nome: 'database-url', variavel: 'DATABASE_URL' }
  { nome: 'nextauth-secret', variavel: 'NEXTAUTH_SECRET' }
  { nome: 'totp-encryption-key', variavel: 'TOTP_ENCRYPTION_KEY' }
  { nome: 'entra-client-id', variavel: 'ENTRA_CLIENT_ID' }
  { nome: 'entra-client-secret', variavel: 'ENTRA_CLIENT_SECRET' }
  { nome: 'entra-tenant-id', variavel: 'ENTRA_TENANT_ID' }
]

var configuracoesKeyVault = [
  for s in segredos: {
    name: s.variavel
    value: '@Microsoft.KeyVault(SecretUri=${cofreUri}secrets/${s.nome})'
  }
]

var configuracoesFixas = [
  { name: 'WEBSITES_PORT', value: '3000' }
  { name: 'WEBSITES_ENABLE_APP_SERVICE_STORAGE', value: 'false' }
  { name: 'NODE_ENV', value: 'production' }
  { name: 'NEXTAUTH_URL', value: 'https://${nomeWeb}.azurewebsites.net' }
]

var nomeWeb = '${prefixo}-web-${sufixo}'

resource web 'Microsoft.Web/sites@2023-12-01' = if (implantarAplicacao) {
  name: nomeWeb
  location: local
  kind: 'app,linux,container'
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identidade.id}': {} }
  }
  properties: {
    serverFarmId: plano.id
    httpsOnly: true
    clientAffinityEnabled: false
    virtualNetworkSubnetId: base.outputs.subnetAplicacaoId
    keyVaultReferenceIdentity: identidade.id
    vnetRouteAllEnabled: true
    siteConfig: {
      linuxFxVersion: 'DOCKER|${imagem}'
      acrUseManagedIdentityCreds: !empty(acrNome)
      acrUserManagedIdentityID: empty(acrNome) ? null : identidade.properties.clientId
      alwaysOn: true
      http20Enabled: true
      minTlsVersion: '1.2'
      scmMinTlsVersion: '1.2'
      ftpsState: 'Disabled'
      remoteDebuggingEnabled: false
      // Uma instância: o limite de tentativas do MFA fica em memória (exceção E4).
      numberOfWorkers: 1
      ipSecurityRestrictionsDefaultAction: 'Deny'
      ipSecurityRestrictions: [
        for (cidr, i) in ipsValidados: {
          name: 'permitido-${i}'
          action: 'Allow'
          priority: 100 + i
          ipAddress: cidr
        }
      ]
      // O site de deploy (SCM/Kudu) segue as mesmas restrições do painel.
      scmIpSecurityRestrictionsUseMain: true
      appSettings: concat(configuracoesFixas, configuracoesKeyVault)
    }
  }
  dependsOn: [gravacaoSegredos]
}

// Desliga autenticação básica (usuário e senha) no FTP e no deploy.
resource semFtpBasico 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2023-12-01' = if (implantarAplicacao) {
  parent: web
  name: 'ftp'
  properties: { allow: false }
}

resource semScmBasico 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2023-12-01' = if (implantarAplicacao) {
  parent: web
  name: 'scm'
  properties: { allow: false }
}

resource diagnosticoWeb 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = if (implantarAplicacao) {
  name: 'para-log-analytics'
  scope: web
  properties: {
    workspaceId: base.outputs.logsId
    logs: [{ categoryGroup: 'allLogs', enabled: true }]
    metrics: [{ category: 'AllMetrics', enabled: true }]
  }
}

output urlAplicacao string = 'https://${nomeWeb}.azurewebsites.net'
output redirectUriEntra string = 'https://${nomeWeb}.azurewebsites.net/api/auth/callback/azure-ad'
output hostPostgres string = base.outputs.postgresHost
output nomeKeyVault string = base.outputs.cofreNome
output ipSaida string = base.outputs.ipSaida
