// GovernorWeb — canal SENTINEL das integrações de saída (v0.3.0-alpha.5)
//
// Tabela personalizada GovernorWebAlertas_CL no workspace do Log Analytics que o Microsoft Sentinel
// usa, endpoint de coleta (DCE) e regra de coleta (DCR) para a Logs Ingestion API. A identidade do
// coletor recebe só *Monitoring Metrics Publisher* nesta DCR: grava alertas nesta tabela e em nada
// mais, sem chave de workspace nem segredo. Implantado no resource group do workspace.

@description('Prefixo curto para os nomes dos recursos.')
param prefixo string

@description('Região do workspace (a DCR precisa estar na mesma).')
param local string

@description('Nome do workspace do Log Analytics (o do Sentinel), neste resource group.')
param workspaceNome string

@description('principalId da identidade gerenciada do coletor.')
param coletorPrincipalId string

@description('Retenção da tabela de alertas, em dias.')
@minValue(30)
@maxValue(730)
param retencaoDias int = 90

var colunas = [
  { name: 'TimeGenerated', type: 'datetime' }
  { name: 'AlertaId', type: 'string' }
  { name: 'OrganizacaoId', type: 'string' }
  { name: 'Origem', type: 'string' }
  { name: 'Categoria', type: 'string' }
  { name: 'Titulo', type: 'string' }
  { name: 'Severidade', type: 'string' }
  { name: 'CriadoEm', type: 'datetime' }
  { name: 'Link', type: 'string' }
]

// Monitoring Metrics Publisher: permite enviar dados à DCR (e só isso).
var roleMetricsPublisher = '3913510d-42f4-4e42-8a64-420c390055eb'

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: workspaceNome
}

resource tabela 'Microsoft.OperationalInsights/workspaces/tables@2022-10-01' = {
  parent: workspace
  name: 'GovernorWebAlertas_CL'
  properties: {
    plan: 'Analytics'
    retentionInDays: retencaoDias
    schema: {
      name: 'GovernorWebAlertas_CL'
      columns: colunas
    }
  }
}

resource dce 'Microsoft.Insights/dataCollectionEndpoints@2023-03-11' = {
  name: '${prefixo}-dce-alertas'
  location: local
  properties: {
    description: 'Ingestão dos alertas do GovernorWeb (Logs Ingestion API)'
    networkAcls: { publicNetworkAccess: 'Enabled' }
  }
}

resource dcr 'Microsoft.Insights/dataCollectionRules@2023-03-11' = {
  name: '${prefixo}-dcr-alertas'
  location: local
  properties: {
    description: 'Alertas do GovernorWeb para a tabela GovernorWebAlertas_CL'
    dataCollectionEndpointId: dce.id
    streamDeclarations: {
      'Custom-GovernorWebAlertas_CL': { columns: colunas }
    }
    destinations: {
      logAnalytics: [{ name: 'workspace', workspaceResourceId: workspace.id }]
    }
    dataFlows: [
      {
        streams: ['Custom-GovernorWebAlertas_CL']
        destinations: ['workspace']
        transformKql: 'source'
        outputStream: 'Custom-GovernorWebAlertas_CL'
      }
    ]
  }
  dependsOn: [tabela]
}

resource publicador 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(dcr.id, coletorPrincipalId, roleMetricsPublisher)
  scope: dcr
  properties: {
    principalId: coletorPrincipalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleMetricsPublisher)
  }
}

output endpoint string = dce.properties.logsIngestion.endpoint
output dcrId string = dcr.properties.immutableId
