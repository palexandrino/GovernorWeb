// GovernorWeb — tarefas de banco implantadas à parte (migração ou bootstrap)
//
// Roda depois da base (containerapps.bicep ou webapp.bicep com implantarAplicacao=false)
// e antes da aplicação. O ARM considera o container pronto assim que ele inicia, sem
// esperar o fim, por isso quem aguarda o término e confere o código de saída é o
// infra/azure/implantar.sh, que também apaga o container depois do sucesso.

targetScope = 'resourceGroup'

@description('Mesmo prefixo usado na base.')
@minLength(3)
@maxLength(10)
param prefixo string

param local string = resourceGroup().location

@allowed(['migracao', 'bootstrap'])
param tarefa string = 'migracao'

@description('Argumentos do bootstrap, passados ao scripts/bootstrap.ts.')
param argumentosBootstrap array = []

@description('Identificador único da execução (o implantar.sh usa data e hora).')
param execucao string

@description('Imagem de migração (target "migracao" do Dockerfile), de preferência por digest.')
param imagemMigracao string

@description('Nome do Azure Container Registry, se a imagem estiver nele.')
param acrNome string = ''

param postgresAdminLogin string = 'gwadmin'

@secure()
param postgresAdminSenha string = ''

@secure()
param senhaDona string

@secure()
param senhaApp string = ''

@secure()
@description('Senha da role governorweb_coletor. Vazia = a role fica como está (não desliga um coletor existente).')
param senhaColetor string = ''

var sufixo = uniqueString(resourceGroup().id, prefixo)

resource identidade 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: '${prefixo}-id'
}

resource rede 'Microsoft.Network/virtualNetworks@2024-05-01' existing = {
  name: '${prefixo}-vnet'
}

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: '${prefixo}-pg-${sufixo}'
}

resource registro 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = if (!empty(acrNome)) {
  name: acrNome
}

module migracao 'modulos/migracao.bicep' = {
  name: 'governorweb-${tarefa}-${execucao}'
  params: {
    prefixo: prefixo
    local: local
    tarefa: tarefa
    argumentosBootstrap: argumentosBootstrap
    execucao: execucao
    imagemMigracao: imagemMigracao
    subnetMigracaoId: '${rede.id}/subnets/migracao'
    identidadeId: identidade.id
    acrServidor: empty(acrNome) ? '' : registro!.properties.loginServer
    postgresHost: postgres.properties.fullyQualifiedDomainName
    postgresAdminLogin: postgresAdminLogin
    postgresAdminSenha: postgresAdminSenha
    senhaDona: senhaDona
    senhaApp: senhaApp
    senhaColetor: senhaColetor
  }
}

output nomeContainer string = migracao.outputs.nomeExecucao
