// Parâmetros de exemplo. Os segredos vêm de variáveis de ambiente do terminal,
// nunca de arquivo versionado. Veja docs/implantacao-azure.md.
using 'containerapps.bicep'

param prefixo = readEnvironmentVariable('GW_PREFIXO', 'gwlab')
param imagem = readEnvironmentVariable('GW_IMAGEM')
param implantarAplicacao = readEnvironmentVariable('GW_IMPLANTAR_APLICACAO', 'true') == 'true'
param acrNome = readEnvironmentVariable('GW_ACR', '')
param ipsPermitidos = map(split(readEnvironmentVariable('GW_IPS_PERMITIDOS'), ','), ip => trim(ip))

param postgresAdminSenha = readEnvironmentVariable('GW_PG_ADMIN_SENHA')
param senhaApp = readEnvironmentVariable('GW_PG_APP_SENHA')
param nextauthSecret = readEnvironmentVariable('GW_NEXTAUTH_SECRET')
param totpChave = readEnvironmentVariable('GW_TOTP_CHAVE')
param entraClientId = readEnvironmentVariable('GW_ENTRA_CLIENT_ID')
param entraTenantId = readEnvironmentVariable('GW_ENTRA_TENANT_ID')
param entraClientSecret = readEnvironmentVariable('GW_ENTRA_CLIENT_SECRET')
