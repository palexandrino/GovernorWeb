// GovernorWeb — segredos no Key Vault e quem pode ler cada um
//
// O Key Vault não tem acesso público, então os segredos são gravados pelo plano de
// controle do Azure (Resource Manager), que funciona mesmo com o cofre privado.
// Os valores chegam como parâmetros seguros: não ficam no template nem no histórico do deploy.
//
// Acesso por segredo (ameaça T30): a identidade da web lê só os segredos da web e a do
// coletor lê só os do coletor. As chaves dos tenants monitorados nunca chegam à web, e cada
// processo tem a própria conexão com o banco (roles governorweb_app e governorweb_coletor, issue #52).

param cofreNome string
param postgresHost string

@description('principalId da identidade gerenciada da web.')
param webPrincipalId string

@description('principalId da identidade gerenciada do coletor. Vazio = sem coletor neste deploy.')
param coletorPrincipalId string = ''

@secure()
param senhaApp string

@secure()
@description('Senha da role governorweb_coletor. Obrigatória com coletor.')
param senhaColetor string = ''

@secure()
param nextauthSecret string

@secure()
param totpChave string

param entraClientId string
param entraTenantId string

@secure()
param entraClientSecret string

// ─── Credenciais do coletor (opcionais: só as fontes que forem usadas) ────────

@description('Application (client) ID do app multi-tenant de coleta. Vazio = sem conector Microsoft.')
param msClientId string = ''

@secure()
@description('Certificado público (PEM) do app de coleta.')
param msCertPem string = ''

@secure()
@description('Chave privada (PEM) do certificado do app de coleta.')
param msKeyPem string = ''

@description('E-mail da service account do Google. Vazio = sem conector Google.')
param googleSaEmail string = ''

@secure()
@description('Chave privada (PEM) da service account do Google. Só sem federação; com googleWifAudience, é ignorada.')
param googleSaKeyPem string = ''

@description('Audiência do provedor do pool de federação do Google. Com ela, o coletor não usa chave (recomendado).')
param googleWifAudience string = ''

@secure()
@description('URL do webhook de alertas (opcional). Fica só no Key Vault e só o coletor lê.')
param alertaWebhookUrl string = ''

@secure()
@description('Chave da assinatura HMAC dos alertas (opcional, recomendada).')
param alertaWebhookSegredo string = ''

@secure()
@description('Senha SMTP do canal de e-mail (opcional). Só o coletor lê.')
param alertaEmailSenha string = ''

@secure()
@description('Token de API do Jira (opcional). Só o coletor lê.')
param alertaJiraToken string = ''

@secure()
@description('Senha do usuário de integração do ServiceNow (opcional). Só o coletor lê.')
param alertaServiceNowSenha string = ''

var comColetor = !empty(coletorPrincipalId)
var comMicrosoft = comColetor && !empty(msClientId)
var comGoogle = comColetor && !empty(googleSaEmail)
// Com federação, nenhuma chave do Google é gravada (exceção E6 encerrada).
var comGoogleChave = comGoogle && empty(googleWifAudience)

// Credencial pela metade falha no deploy, não na primeira coleta (as variáveis são usadas nas
// condições dos segredos abaixo, então o ARM sempre as avalia).
var validacaoMicrosoft = comMicrosoft && (empty(msCertPem) || empty(msKeyPem))
  ? fail('Com msClientId, informe também msCertPem e msKeyPem.')
  : true
var validacaoColetor = comColetor && empty(senhaColetor)
  ? fail('Com coletor, informe senhaColetor (GW_PG_COLETOR_SENHA): o coletor tem role própria no banco.')
  : true
var validacaoGoogle = comGoogleChave && empty(googleSaKeyPem)
  ? fail('Com googleSaEmail, informe googleWifAudience (federação, recomendado) ou googleSaKeyPem.')
  : true

resource cofre 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: cofreNome
}

// ─── Segredos da web ─────────────────────────────────────────────────────────

resource databaseUrl 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: cofre
  name: 'database-url'
  properties: {
    value: 'postgresql://governorweb_app:${uriComponent(senhaApp)}@${postgresHost}:5432/governorweb?sslmode=require'
    contentType: 'text/plain'
  }
}

resource segredoNextauth 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: cofre
  name: 'nextauth-secret'
  properties: { value: nextauthSecret }
}

resource segredoTotp 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: cofre
  name: 'totp-encryption-key'
  properties: { value: totpChave }
}

resource segredoEntraId 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: cofre
  name: 'entra-client-id'
  properties: { value: entraClientId }
}

resource segredoEntraTenant 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: cofre
  name: 'entra-tenant-id'
  properties: { value: entraTenantId }
}

resource segredoEntraSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: cofre
  name: 'entra-client-secret'
  properties: { value: entraClientSecret }
}

// ─── Segredos do coletor ─────────────────────────────────────────────────────

resource databaseUrlColetor 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (comColetor && validacaoColetor) {
  parent: cofre
  name: 'database-url-coletor'
  properties: {
    value: 'postgresql://governorweb_coletor:${uriComponent(senhaColetor)}@${postgresHost}:5432/governorweb?sslmode=require'
    contentType: 'text/plain'
  }
}

resource segredoMsClientId 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (comMicrosoft && validacaoMicrosoft) {
  parent: cofre
  name: 'gw-ms-client-id'
  properties: { value: msClientId }
}

resource segredoMsCert 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (comMicrosoft && validacaoMicrosoft) {
  parent: cofre
  name: 'gw-ms-cert-pem'
  properties: { value: msCertPem, contentType: 'application/x-pem-file' }
}

resource segredoMsKey 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (comMicrosoft && validacaoMicrosoft) {
  parent: cofre
  name: 'gw-ms-key-pem'
  properties: { value: msKeyPem, contentType: 'application/x-pem-file' }
}

resource segredoGoogleEmail 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (comGoogle && validacaoGoogle) {
  parent: cofre
  name: 'gw-google-sa-email'
  properties: { value: googleSaEmail }
}

resource segredoGoogleKey 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (comGoogleChave && validacaoGoogle) {
  parent: cofre
  name: 'gw-google-sa-key-pem'
  properties: { value: googleSaKeyPem, contentType: 'application/x-pem-file' }
}

// Alertas por webhook (opcional): a URL pode carregar token (Teams, Slack), por isso é segredo.
var comAlerta = comColetor && !empty(alertaWebhookUrl)
var comAlertaAssinatura = comAlerta && !empty(alertaWebhookSegredo)

resource segredoAlertaUrl 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (comAlerta) {
  parent: cofre
  name: 'gw-alerta-webhook-url'
  properties: { value: alertaWebhookUrl }
}

resource segredoAlertaChave 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (comAlertaAssinatura) {
  parent: cofre
  name: 'gw-alerta-webhook-segredo'
  properties: { value: alertaWebhookSegredo }
}

// Credenciais das outras integrações de saída (v0.3.0-alpha.5): só o coletor lê, nunca o banco.
var comEmailSenha = comColetor && !empty(alertaEmailSenha)
var comJiraToken = comColetor && !empty(alertaJiraToken)
var comServiceNowSenha = comColetor && !empty(alertaServiceNowSenha)

resource segredoEmailSenha 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (comEmailSenha) {
  parent: cofre
  name: 'gw-alerta-email-senha'
  properties: { value: alertaEmailSenha }
}

resource segredoJiraToken 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (comJiraToken) {
  parent: cofre
  name: 'gw-alerta-jira-token'
  properties: { value: alertaJiraToken }
}

resource segredoServiceNowSenha 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (comServiceNowSenha) {
  parent: cofre
  name: 'gw-alerta-servicenow-senha'
  properties: { value: alertaServiceNowSenha }
}

// ─── Quem lê o quê (Key Vault Secrets User no escopo de cada segredo) ─────────

var roleKeyVaultSecretsUser = '4633458b-17de-408a-b874-0445c86b69e6'

var segredosWeb = [
  'database-url'
  'nextauth-secret'
  'totp-encryption-key'
  'entra-client-id'
  'entra-tenant-id'
  'entra-client-secret'
]

// O coletor tem a própria role de banco (governorweb_coletor, com RLS) e nada do login do painel.
// Nunca a database-url da web: o verificador de infraestrutura confere (regra 9).
var segredosColetor = concat(
  comColetor ? ['database-url-coletor'] : [],
  comMicrosoft ? ['gw-ms-client-id', 'gw-ms-cert-pem', 'gw-ms-key-pem'] : [],
  comGoogle ? ['gw-google-sa-email'] : [],
  comGoogleChave ? ['gw-google-sa-key-pem'] : [],
  comAlerta ? ['gw-alerta-webhook-url'] : [],
  comAlertaAssinatura ? ['gw-alerta-webhook-segredo'] : [],
  comEmailSenha ? ['gw-alerta-email-senha'] : [],
  comJiraToken ? ['gw-alerta-jira-token'] : [],
  comServiceNowSenha ? ['gw-alerta-servicenow-senha'] : []
)

resource refWeb 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = [
  for nome in segredosWeb: {
    parent: cofre
    name: nome
  }
]

resource acessoWeb 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for (nome, i) in segredosWeb: {
    name: guid(cofre.id, nome, webPrincipalId, roleKeyVaultSecretsUser)
    scope: refWeb[i]
    properties: {
      principalId: webPrincipalId
      principalType: 'ServicePrincipal'
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKeyVaultSecretsUser)
    }
    dependsOn: [databaseUrl, segredoNextauth, segredoTotp, segredoEntraId, segredoEntraTenant, segredoEntraSecret]
  }
]

resource refColetor 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = [
  for nome in segredosColetor: {
    parent: cofre
    name: nome
  }
]

resource acessoColetor 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for (nome, i) in segredosColetor: {
    name: guid(cofre.id, nome, coletorPrincipalId, roleKeyVaultSecretsUser)
    scope: refColetor[i]
    properties: {
      principalId: coletorPrincipalId
      principalType: 'ServicePrincipal'
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKeyVaultSecretsUser)
    }
    dependsOn: [databaseUrlColetor, segredoMsClientId, segredoMsCert, segredoMsKey, segredoGoogleEmail, segredoGoogleKey, segredoAlertaUrl, segredoAlertaChave, segredoEmailSenha, segredoJiraToken, segredoServiceNowSenha]
  }
]

output nomes array = segredosWeb
output segredosColetor array = segredosColetor
