// GovernorWeb — tarefa de banco de uso único dentro da rede privada
//
// Sobe um Azure Container Instance (restartPolicy: Never) na sub-rede "migracao", com a
// imagem do target "migracao" do Dockerfile. Duas tarefas:
//   - migracao: roles e senhas (infra/db/00-roles.sql) + prisma migrate deploy;
//   - bootstrap: primeira organização e primeiro ADMIN (scripts/bootstrap.ts), só com a
//     credencial da role dona.
// As credenciais entram só aqui, como variáveis seguras, e nunca chegam à aplicação.
// Quem espera o fim, confere o código de saída e apaga o container é o script de cima.

param prefixo string
param local string

@allowed(['migracao', 'bootstrap'])
param tarefa string = 'migracao'

@description('Argumentos do bootstrap (ex.: ["--listar"]). Passados como lista, sem shell no meio.')
param argumentosBootstrap array = []

@description('Identificador da execução (ex.: a tag ou o digest da versão). Uma execução nova exige um valor novo.')
param execucao string

@description('Imagem de migração (target "migracao" do Dockerfile).')
param imagemMigracao string

param subnetMigracaoId string
param identidadeId string
param acrServidor string
param postgresHost string
param postgresAdminLogin string = ''

@secure()
param postgresAdminSenha string = ''

@secure()
@description('Senha da role governorweb_owner.')
param senhaDona string

@secure()
@description('Senha da role governorweb_app (a mesma da DATABASE_URL guardada no Key Vault). Só na migração.')
param senhaApp string = ''

@secure()
@description('Senha da role governorweb_coletor (a mesma da database-url-coletor). Vazia = a role fica como está. Só na migração.')
param senhaColetor string = ''

var ehMigracao = tarefa == 'migracao'

// Menor privilégio: o bootstrap recebe só o host e a senha da role dona.
var variaveisComuns = [
  { name: 'POSTGRES_HOST', value: postgresHost }
  { name: 'OWNER_PASSWORD', secureValue: senhaDona }
]
var variaveisMigracao = [
  { name: 'POSTGRES_ADMIN_USER', value: postgresAdminLogin }
  { name: 'POSTGRES_ADMIN_PASSWORD', secureValue: postgresAdminSenha }
  { name: 'APP_PASSWORD', secureValue: senhaApp }
  { name: 'COLETOR_PASSWORD', secureValue: senhaColetor }
]

resource migracao 'Microsoft.ContainerInstance/containerGroups@2023-05-01' = {
  name: take('${prefixo}-${tarefa}-${toLower(replace(execucao, '.', '-'))}', 63)
  location: local
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identidadeId}': {} }
  }
  properties: {
    osType: 'Linux'
    restartPolicy: 'Never'
    subnetIds: [{ id: subnetMigracaoId }]
    imageRegistryCredentials: empty(acrServidor) ? [] : [{ server: acrServidor, identity: identidadeId }]
    containers: [
      {
        name: tarefa
        properties: {
          image: imagemMigracao
          command: ehMigracao ? null : concat(['sh', 'infra/db/bootstrap.sh'], argumentosBootstrap)
          resources: { requests: { cpu: 1, memoryInGB: json('1.5') } }
          environmentVariables: ehMigracao ? concat(variaveisComuns, variaveisMigracao) : variaveisComuns
        }
      }
    ]
  }
}

output nomeExecucao string = migracao.name
