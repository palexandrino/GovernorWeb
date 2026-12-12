// GovernorWeb — segredos da aplicação no Key Vault
//
// O Key Vault não tem acesso público, então os segredos são gravados pelo plano de
// controle do Azure (Resource Manager), que funciona mesmo com o cofre privado.
// Os valores chegam como parâmetros seguros: não ficam no template nem no histórico do deploy.

param cofreNome string
param postgresHost string

@secure()
param senhaApp string

@secure()
param nextauthSecret string

@secure()
param totpChave string

param entraClientId string
param entraTenantId string

@secure()
param entraClientSecret string

resource cofre 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: cofreNome
}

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

output nomes array = [
  databaseUrl.name
  segredoNextauth.name
  segredoTotp.name
  segredoEntraId.name
  segredoEntraTenant.name
  segredoEntraSecret.name
]
