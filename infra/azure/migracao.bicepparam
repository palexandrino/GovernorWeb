// Parâmetros da migração. Segredos vêm de variáveis de ambiente, nunca de arquivo versionado.
using 'migracao.bicep'

param prefixo = readEnvironmentVariable('GW_PREFIXO', 'gwlab')
param tarefa = readEnvironmentVariable('GW_TAREFA', 'migracao')
param argumentosBootstrap = json(readEnvironmentVariable('GW_BOOTSTRAP_ARGUMENTOS', '[]'))
param execucao = readEnvironmentVariable('GW_EXECUCAO_MIGRACAO')
param imagemMigracao = readEnvironmentVariable('GW_IMAGEM_MIGRACAO')
param acrNome = readEnvironmentVariable('GW_ACR', '')
param postgresAdminSenha = readEnvironmentVariable('GW_PG_ADMIN_SENHA', '')
param senhaDona = readEnvironmentVariable('GW_PG_DONA_SENHA')
param senhaApp = readEnvironmentVariable('GW_PG_APP_SENHA', '')
param senhaColetor = readEnvironmentVariable('GW_PG_COLETOR_SENHA', '')
