// GovernorWeb — implantação no Azure Container Apps (recomendada)
//
// Base comum (rede, NAT, Key Vault, PostgreSQL privado, logs) + ambiente de Container Apps
// com o painel e, opcionalmente, o coletor. Cada um tem a própria identidade gerenciada e lê
// do Key Vault só os próprios segredos: as chaves dos tenants nunca chegam à web (T30).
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

@minValue(30)
@maxValue(3650)
@description('Retenção imutável de cada âncora da trilha de auditoria, em dias (só com o coletor).')
param retencaoAncoraDias int = 365

@description('Liga a gravação da âncora no Blob. Deixe false no primeiro deploy, bloqueie a política de imutabilidade e então ligue (docs/implantacao-azure.md, seção 6).')
param ancoraBlobAtiva bool = false

@description('E-mail que recebe os alertas da trilha de auditoria (opcional).')
param emailAlertasAuditoria string = ''

@description('true depois de bloquear a política de imutabilidade da âncora: o deploy deixa de reenviá-la.')
param politicaAncoraBloqueada bool = false

@description('Imagem do coletor (docker build --target coletor), de preferência por digest. Vazio = sem coletor.')
param imagemColetor string = ''

@description('Application (client) ID do app multi-tenant de coleta (público: a web usa para o link de consentimento).')
param msClientId string = ''

@secure()
@description('Certificado público (PEM) do app de coleta. Vai só para o coletor.')
param msCertPem string = ''

@secure()
@description('Chave privada (PEM) do certificado do app de coleta. Vai só para o coletor.')
param msKeyPem string = ''

@description('E-mail da service account do Google (opcional).')
param googleSaEmail string = ''

@secure()
@description('Chave privada (PEM) da service account do Google. Só sem federação; vai só para o coletor.')
param googleSaKeyPem string = ''

@description('Federação do Google sem chave (recomendado): //iam.googleapis.com/projects/NÚMERO/locations/global/workloadIdentityPools/POOL/providers/PROVEDOR.')
param googleWifAudience string = ''

@secure()
@description('URL do webhook de alertas do coletor (opcional; https). Vai para o Key Vault, nunca para o banco.')
param alertaWebhookUrl string = ''

@secure()
@description('Chave da assinatura HMAC-SHA256 dos alertas (opcional, recomendada; 32 caracteres ou mais).')
param alertaWebhookSegredo string = ''

@description('Severidade mínima para alertar.')
@allowed(['BAIXA', 'MEDIA', 'ALTA', 'CRITICA'])
param alertaSeveridadeMinima string = 'ALTA'

// ─── Outras integrações de saída (v0.3.0-alpha.5; ver docs/alertas.md) ───────
// Endereços e nomes vão como variáveis do coletor; senhas e tokens, para o Key Vault.

@description('E-mail: servidor SMTP (ex.: smtp.office365.com). Vazio desliga o canal.')
param alertaEmailSmtpHost string = ''
@description('E-mail: porta SMTP (587 com STARTTLS ou 465 com TLS direto).')
param alertaEmailSmtpPorta string = '587'
@description('E-mail: usuário SMTP (opcional).')
param alertaEmailSmtpUsuario string = ''
@secure()
@description('E-mail: senha SMTP (opcional). Vai para o Key Vault.')
param alertaEmailSmtpSenha string = ''
@description('E-mail: remetente.')
param alertaEmailDe string = ''
@description('E-mail: destinatários, separados por vírgula (até 20).')
param alertaEmailPara string = ''

@description('Microsoft Sentinel: cria tabela, DCE e DCR no workspace e dá à identidade do coletor só o papel de publicar nessa DCR.')
param alertaSentinel bool = false
@description('Sentinel: workspace do Log Analytics usado pelo Sentinel (vazio = o workspace da plataforma).')
param alertaSentinelWorkspaceNome string = ''
@description('Sentinel: resource group desse workspace (vazio = este).')
param alertaSentinelWorkspaceRg string = ''
@description('Sentinel: região desse workspace (vazio = a deste deploy).')
param alertaSentinelLocal string = ''

@description('Syslog (CEF sobre TLS): host do receptor. Vazio desliga o canal.')
param alertaSyslogHost string = ''
@description('Syslog: porta TLS do receptor.')
param alertaSyslogPorta string = '6514'
@description('Syslog: CA que assina o certificado do receptor, em PEM (opcional; valor público).')
param alertaSyslogCaPem string = ''
@description('Syslog: nome conferido no certificado quando o host é um IP (opcional).')
param alertaSyslogNomeServidor string = ''

@description('Jira Cloud: endereço base (https://empresa.atlassian.net). Vazio desliga o canal.')
param alertaJiraUrl string = ''
@description('Jira: e-mail da conta de integração.')
param alertaJiraEmail string = ''
@secure()
@description('Jira: token de API da conta de integração. Vai para o Key Vault.')
param alertaJiraToken string = ''
@description('Jira: chave do projeto (ex.: SEG).')
param alertaJiraProjeto string = ''
@description('Jira: tipo do chamado.')
param alertaJiraTipo string = 'Task'

@description('ServiceNow: endereço base (https://empresa.service-now.com). Vazio desliga o canal.')
param alertaServiceNowUrl string = ''
@description('ServiceNow: usuário de integração.')
param alertaServiceNowUsuario string = ''
@secure()
@description('ServiceNow: senha do usuário de integração. Vai para o Key Vault.')
param alertaServiceNowSenha string = ''
@description('ServiceNow: grupo de atribuição (nome ou sys_id; opcional).')
param alertaServiceNowGrupo string = ''

@description('Severidade mínima por canal (vazio = a geral). Ex.: { JIRA: \'CRITICA\', SENTINEL: \'MEDIA\' }.')
param alertaSeveridadePorCanal object = {}

@description('Application ID URI do app do Entra que o provedor do pool aceita como audiência (ex.: api://governorweb-google).')
param googleWifRecursoEntra string = ''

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
@description('Senha da role governorweb_coletor (obrigatória com coletor). Vira a DATABASE_URL do coletor no Key Vault.')
param senhaColetor string = ''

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

var comColetor = !empty(imagemColetor)

// Federação do Google pela metade falha no deploy, não na primeira coleta.
var validacaoFederacao = !empty(googleWifAudience) && (empty(googleWifRecursoEntra) || !startsWith(googleWifAudience, '//iam.googleapis.com/projects/'))
  ? fail('Com googleWifAudience (//iam.googleapis.com/projects/...), informe também googleWifRecursoEntra.')
  : true

// Identidade própria do coletor: só ela lê as credenciais dos tenants.
resource identidadeColetor 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (comColetor) {
  name: '${prefixo}-coletor-id'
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
    identidadeColetorNome: comColetor ? identidadeColetor.name : ''
  }
}

// Âncora externa da cadeia de auditoria (E1): só com o coletor, que é quem exporta.
module ancora 'modulos/ancora.bicep' = if (comColetor) {
  name: 'governorweb-ancora'
  params: {
    prefixo: prefixo
    local: local
    redeId: base.outputs.redeId
    coletorPrincipalId: comColetor ? identidadeColetor!.properties.principalId : ''
    webPrincipalId: identidade.properties.principalId
    retencaoDias: retencaoAncoraDias
    logsId: base.outputs.logsId
    nomeColetor: '${prefixo}-coletor'
    emailAlertas: emailAlertasAuditoria
    politicaBloqueada: politicaAncoraBloqueada
  }
}

module gravacaoSegredos 'modulos/segredos.bicep' = {
  name: 'governorweb-segredos'
  params: {
    cofreNome: base.outputs.cofreNome
    postgresHost: base.outputs.postgresHost
    senhaApp: senhaApp
    senhaColetor: senhaColetor
    nextauthSecret: nextauthSecret
    totpChave: totpChave
    entraClientId: entraClientId
    entraTenantId: entraTenantId
    entraClientSecret: entraClientSecret
    webPrincipalId: identidade.properties.principalId
    coletorPrincipalId: comColetor ? identidadeColetor!.properties.principalId : ''
    msClientId: msClientId
    msCertPem: msCertPem
    msKeyPem: msKeyPem
    googleSaEmail: googleSaEmail
    googleSaKeyPem: googleSaKeyPem
    googleWifAudience: googleWifAudience
    alertaWebhookUrl: alertaWebhookUrl
    alertaWebhookSegredo: alertaWebhookSegredo
    alertaEmailSenha: empty(alertaEmailSmtpHost) ? '' : alertaEmailSmtpSenha
    alertaJiraToken: empty(alertaJiraUrl) ? '' : alertaJiraToken
    alertaServiceNowSenha: empty(alertaServiceNowUrl) ? '' : alertaServiceNowSenha
  }
}

// Alertas: mesma regra do módulo segredos (calculada aqui para a lista do coletor).
var validacaoAlerta = empty(alertaWebhookUrl) || startsWith(alertaWebhookUrl, 'https://')
  ? true
  : fail('alertaWebhookUrl precisa começar com https://.')
var comAlerta = validacaoAlerta && !empty(alertaWebhookUrl)
var comAlertaAssinatura = comAlerta && !empty(alertaWebhookSegredo)
var comEmailSenha = comColetor && !empty(alertaEmailSmtpHost) && !empty(alertaEmailSmtpSenha)
var comJiraToken = comColetor && !empty(alertaJiraUrl) && !empty(alertaJiraToken)
var comServiceNowSenha = comColetor && !empty(alertaServiceNowUrl) && !empty(alertaServiceNowSenha)
var comSentinel = comColetor && alertaSentinel

// Sentinel: tabela, DCE e DCR no resource group do workspace; a identidade do coletor só publica nessa DCR.
module sentinel 'modulos/sentinel.bicep' = if (comSentinel) {
  name: 'governorweb-sentinel'
  scope: resourceGroup(empty(alertaSentinelWorkspaceRg) ? resourceGroup().name : alertaSentinelWorkspaceRg)
  params: {
    prefixo: prefixo
    local: empty(alertaSentinelLocal) ? local : alertaSentinelLocal
    workspaceNome: empty(alertaSentinelWorkspaceNome) ? base.outputs.logsNome : alertaSentinelWorkspaceNome
    coletorPrincipalId: comColetor ? identidadeColetor!.properties.principalId : ''
  }
}

// Variáveis (não secretas) das integrações de saída: só as dos canais ligados.
var envSeveridadePorCanal = [for c in items(alertaSeveridadePorCanal): { name: 'GW_ALERTA_${toUpper(c.key)}_SEVERIDADE_MINIMA', value: string(c.value) }]
var envIntegracoes = concat(
  empty(alertaEmailSmtpHost)
    ? []
    : concat(
        [
          { name: 'GW_ALERTA_EMAIL_SMTP_HOST', value: alertaEmailSmtpHost }
          { name: 'GW_ALERTA_EMAIL_SMTP_PORTA', value: alertaEmailSmtpPorta }
          { name: 'GW_ALERTA_EMAIL_DE', value: alertaEmailDe }
          { name: 'GW_ALERTA_EMAIL_PARA', value: alertaEmailPara }
        ],
        empty(alertaEmailSmtpUsuario) ? [] : [{ name: 'GW_ALERTA_EMAIL_SMTP_USUARIO', value: alertaEmailSmtpUsuario }]
      ),
  comSentinel
    ? [
        { name: 'GW_ALERTA_SENTINEL_ENDPOINT', value: sentinel!.outputs.endpoint }
        { name: 'GW_ALERTA_SENTINEL_DCR_ID', value: sentinel!.outputs.dcrId }
      ]
    : [],
  empty(alertaSyslogHost)
    ? []
    : concat(
        [
          { name: 'GW_ALERTA_SYSLOG_HOST', value: alertaSyslogHost }
          { name: 'GW_ALERTA_SYSLOG_PORTA', value: alertaSyslogPorta }
        ],
        empty(alertaSyslogCaPem) ? [] : [{ name: 'GW_ALERTA_SYSLOG_CA_PEM', value: alertaSyslogCaPem }],
        empty(alertaSyslogNomeServidor) ? [] : [{ name: 'GW_ALERTA_SYSLOG_NOME_SERVIDOR', value: alertaSyslogNomeServidor }]
      ),
  empty(alertaJiraUrl)
    ? []
    : [
        { name: 'GW_ALERTA_JIRA_URL', value: alertaJiraUrl }
        { name: 'GW_ALERTA_JIRA_EMAIL', value: alertaJiraEmail }
        { name: 'GW_ALERTA_JIRA_PROJETO', value: alertaJiraProjeto }
        { name: 'GW_ALERTA_JIRA_TIPO', value: alertaJiraTipo }
      ],
  empty(alertaServiceNowUrl)
    ? []
    : concat(
        [
          { name: 'GW_ALERTA_SERVICENOW_URL', value: alertaServiceNowUrl }
          { name: 'GW_ALERTA_SERVICENOW_USUARIO', value: alertaServiceNowUsuario }
        ],
        empty(alertaServiceNowGrupo) ? [] : [{ name: 'GW_ALERTA_SERVICENOW_GRUPO', value: alertaServiceNowGrupo }]
      ),
  envSeveridadePorCanal
)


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
            // Identificador público, só para montar o link de consentimento do administrador.
            { name: 'GW_MS_CLIENT_ID', value: msClientId }
          ], comColetor && ancoraBlobAtiva ? [
            // Testemunha da âncora (issue #52): a web só LÊ o container imutável, com a própria identidade.
            // Só depois que o coletor passa a gravar no Blob: com o container vazio, a tela acusaria falta de âncora.
            { name: 'GW_ANCORA_BLOB_URL', value: ancora!.outputs.urlContainer }
            { name: 'GW_AZURE_CLIENT_ID', value: identidade.properties.clientId }
          ] : [])
        }
      ]
      // Uma réplica: o limite de tentativas do MFA fica em memória (exceção E4).
      scale: { minReplicas: 1, maxReplicas: 1 }
    }
  }
  dependsOn: [gravacaoSegredos]
}

// ─── Coletor ─────────────────────────────────────────────────────────────────
// Processo contínuo (fila no PostgreSQL + heartbeat), sem ingress: nada entra, só sai pelo
// NAT Gateway para o Graph e as APIs do Google. Uma réplica: a fila já serializa por conector.

// Mesma regra do módulo segredos (calculada aqui porque o for precisa dela no início do deploy).
var segredosColetor = concat(
  ['database-url-coletor'],
  empty(msClientId) ? [] : ['gw-ms-client-id', 'gw-ms-cert-pem', 'gw-ms-key-pem'],
  empty(googleSaEmail) ? [] : ['gw-google-sa-email'],
  empty(googleSaEmail) || !empty(googleWifAudience) ? [] : ['gw-google-sa-key-pem'],
  comAlerta ? ['gw-alerta-webhook-url'] : [],
  comAlertaAssinatura ? ['gw-alerta-webhook-segredo'] : [],
  comEmailSenha ? ['gw-alerta-email-senha'] : [],
  comJiraToken ? ['gw-alerta-jira-token'] : [],
  comServiceNowSenha ? ['gw-alerta-servicenow-senha'] : []
)
var variavelDoSegredo = {
  'database-url-coletor': 'DATABASE_URL'
  'gw-ms-client-id': 'GW_MS_CLIENT_ID'
  'gw-ms-cert-pem': 'GW_MS_CERT_PEM'
  'gw-ms-key-pem': 'GW_MS_KEY_PEM'
  'gw-google-sa-email': 'GW_GOOGLE_SA_EMAIL'
  'gw-google-sa-key-pem': 'GW_GOOGLE_SA_KEY_PEM'
  'gw-alerta-webhook-url': 'GW_ALERTA_WEBHOOK_URL'
  'gw-alerta-webhook-segredo': 'GW_ALERTA_WEBHOOK_SEGREDO'
  'gw-alerta-email-senha': 'GW_ALERTA_EMAIL_SMTP_SENHA'
  'gw-alerta-jira-token': 'GW_ALERTA_JIRA_TOKEN'
  'gw-alerta-servicenow-senha': 'GW_ALERTA_SERVICENOW_SENHA'
}

var envSegredosColetor = [for nome in segredosColetor: { name: variavelDoSegredo[nome], secretRef: nome }]

resource coletor 'Microsoft.App/containerApps@2024-03-01' = if (implantarAplicacao && comColetor) {
  name: '${prefixo}-coletor'
  location: local
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identidadeColetor.id}': {} }
  }
  properties: {
    managedEnvironmentId: ambiente.id
    workloadProfileName: 'Consumption'
    configuration: {
      // Sem bloco ingress: o coletor não recebe conexões.
      activeRevisionsMode: 'Single'
      registries: empty(acrNome) ? [] : [{ server: base.outputs.acrServidor, identity: identidadeColetor.id }]
      secrets: [
        for nome in segredosColetor: {
          name: nome
          keyVaultUrl: '${cofreUri}secrets/${nome}'
          identity: identidadeColetor.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'coletor'
          image: imagemColetor
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: concat(
            envSegredosColetor,
            envIntegracoes,
            // Client ID da identidade gerenciada do coletor (valor público): pede o token do Entra
            // que o STS do Google troca e o token do Storage para gravar a âncora de auditoria.
            [
              { name: 'GW_AZURE_CLIENT_ID', value: identidadeColetor!.properties.clientId }
              { name: 'GW_ANCORA_DESTINOS', value: ancoraBlobAtiva ? 'log,blob' : 'log' }
              { name: 'GW_ALERTA_SEVERIDADE_MINIMA', value: alertaSeveridadeMinima }
              // Link dos alertas: o endereço público da web (o alerta não leva dado pessoal, só o link).
              { name: 'GW_URL_PUBLICA', value: 'https://${web!.properties.configuration.ingress.fqdn}' }
              { name: 'GW_ANCORA_BLOB_URL', value: ancora!.outputs.urlContainer }
            ],
            // Federação do Google: valores públicos (não são segredos).
            empty(googleWifAudience) || !validacaoFederacao
              ? []
              : [
                  { name: 'GW_GOOGLE_WIF_AUDIENCE', value: googleWifAudience }
                  { name: 'GW_GOOGLE_WIF_RECURSO_ENTRA', value: googleWifRecursoEntra }
                ]
          )
        }
      ]
      scale: { minReplicas: 1, maxReplicas: 1 }
    }
  }
  // Os acessos por segredo precisam existir antes da revisão buscar os segredos.
  dependsOn: [gravacaoSegredos]
}

var hostAplicacao = '${nomeWeb}.${ambiente.properties.defaultDomain}'

output urlAplicacao string = 'https://${hostAplicacao}'
output redirectUriEntra string = 'https://${hostAplicacao}/api/auth/callback/azure-ad'
output hostPostgres string = base.outputs.postgresHost
output nomeKeyVault string = base.outputs.cofreNome
output ipSaida string = base.outputs.ipSaida
output principalWeb string = identidade.properties.principalId
output principalColetor string = comColetor ? identidadeColetor!.properties.principalId : ''
output segredosColetor array = comColetor ? segredosColetor : []
output contaAncora string = comColetor ? ancora!.outputs.nomeConta : ''
