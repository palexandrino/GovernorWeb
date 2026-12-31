// GovernorWeb — armazenamento imutável da âncora externa da cadeia de auditoria (E1)
//
// O coletor grava a cabeça da cadeia (organização, sequência e hash) num container com
// imutabilidade por versão (WORM): nenhuma versão gravada pode ser alterada ou apagada antes do
// fim da retenção. Sobrescrever um blob cria uma VERSÃO NOVA (a original continua lá), e a
// verificação lê todas as versões e acusa sobrescrita. Sem chave compartilhada, sem acesso
// público e com endpoint privado. Só a identidade do coletor grava, e só neste container.
// A web não acessa. Operações de escrita e exclusão vão para o Log Analytics, com alertas.
//
// A política de retenção nasce desbloqueada, e cada versão herda a política vigente quando é
// criada. Por isso o coletor só grava no Blob depois do bloqueio (ancoraBlobAtiva):
//   az storage container immutability-policy lock ... (docs/implantacao-azure.md, seção 6)

@description('Prefixo curto para os nomes dos recursos.')
param prefixo string

@description('Região.')
param local string

@description('ID da rede virtual (sub-rede endpoints e link do DNS privado).')
param redeId string

@description('Principal ID da identidade gerenciada do coletor.')
param coletorPrincipalId string

@description('Principal ID da identidade gerenciada da web: só leitura, para a testemunha da âncora (issue #52). Vazio = sem testemunha.')
param webPrincipalId string = ''

@minValue(30)
@maxValue(3650)
@description('Retenção imutável de cada âncora, em dias.')
param retencaoDias int = 365

@description('ID do workspace do Log Analytics (diagnóstico do Blob e alertas).')
param logsId string

@description('Nome do Container App do coletor (filtro dos alertas).')
param nomeColetor string

@description('E-mail que recebe os alertas da trilha de auditoria (opcional).')
param emailAlertas string = ''

@description('true depois que a política de imutabilidade foi bloqueada: o deploy deixa de reenviá-la (a API só cria ou altera política desbloqueada).')
param politicaBloqueada bool = false

var sufixo = uniqueString(resourceGroup().id, prefixo)
var nomeConta = take(toLower('${replace(prefixo, '-', '')}anc${sufixo}'), 24)
var nomeContainer = 'ancora-auditoria'
// Storage Blob Data Contributor: grava e lê blobs. Não altera a política de imutabilidade (plano de controle).
var roleBlobContributor = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
var roleBlobReader = '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1'

resource conta 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: nomeConta
  location: local
  kind: 'StorageV2'
  sku: { name: 'Standard_ZRS' }
  properties: {
    accessTier: 'Hot'
    allowSharedKeyAccess: false
    defaultToOAuthAuthentication: true
    allowBlobPublicAccess: false
    allowCrossTenantReplication: false
    publicNetworkAccess: 'Disabled'
    networkAcls: { defaultAction: 'Deny', bypass: 'None' }
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    // Imutabilidade por versão habilitada na conta (pré-requisito da política no container).
    immutableStorageWithVersioning: { enabled: true }
  }
}

resource servicoBlob 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: conta
  name: 'default'
  properties: {
    isVersioningEnabled: true
    deleteRetentionPolicy: { enabled: true, days: 30 }
    containerDeleteRetentionPolicy: { enabled: true, days: 30 }
  }
}

resource container 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: servicoBlob
  name: nomeContainer
  properties: {
    publicAccess: 'None'
    immutableStorageWithVersioning: { enabled: true }
  }
}

resource politica 'Microsoft.Storage/storageAccounts/blobServices/containers/immutabilityPolicies@2023-05-01' = if (!politicaBloqueada) {
  parent: container
  name: 'default'
  properties: {
    immutabilityPeriodSinceCreationInDays: retencaoDias
    allowProtectedAppendWrites: false
  }
}

// Ninguém apaga a conta por engano (o bloqueio da política, depois, impede até de propósito).
resource travaExclusao 'Microsoft.Authorization/locks@2020-05-01' = {
  name: '${nomeConta}-nao-apagar'
  scope: conta
  properties: {
    level: 'CanNotDelete'
    notes: 'Âncora externa da trilha de auditoria do GovernorWeb (E1).'
  }
}

resource acessoColetor 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(container.id, coletorPrincipalId, roleBlobContributor)
  scope: container
  properties: {
    principalId: coletorPrincipalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleBlobContributor)
  }
}

// Testemunha (issue #52): a web lê as âncoras e confere a cadeia sem depender do coletor.
// Só leitura e só no container: comprometer a web não permite gravar nem apagar âncora.
resource acessoWebLeitura 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(webPrincipalId)) {
  name: guid(container.id, webPrincipalId, roleBlobReader)
  scope: container
  properties: {
    principalId: webPrincipalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleBlobReader)
  }
}

resource dnsBlob 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: 'privatelink.blob.${environment().suffixes.storage}'
  location: 'global'
}

resource dnsBlobLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = {
  parent: dnsBlob
  name: 'vnet'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: { id: redeId }
  }
}

resource endpoint 'Microsoft.Network/privateEndpoints@2024-05-01' = {
  name: '${prefixo}-anc-pe'
  location: local
  properties: {
    subnet: { id: '${redeId}/subnets/endpoints' }
    privateLinkServiceConnections: [
      {
        name: 'blob'
        properties: { privateLinkServiceId: conta.id, groupIds: ['blob'] }
      }
    ]
  }
}

resource endpointDns 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = {
  parent: endpoint
  name: 'padrao'
  properties: {
    privateDnsZoneConfigs: [{ name: 'blob', properties: { privateDnsZoneId: dnsBlob.id } }]
  }
}

// ─── Diagnóstico e alertas ───────────────────────────────────────────────────

resource diagnosticoBlob 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: 'para-log-analytics'
  scope: servicoBlob
  properties: {
    workspaceId: logsId
    logs: [
      { category: 'StorageWrite', enabled: true }
      { category: 'StorageDelete', enabled: true }
      { category: 'StorageRead', enabled: true }
    ]
  }
}

resource grupoAlerta 'Microsoft.Insights/actionGroups@2023-01-01' = if (!empty(emailAlertas)) {
  name: '${prefixo}-alerta-auditoria'
  location: 'global'
  properties: {
    groupShortName: 'gw-audit'
    enabled: true
    emailReceivers: [{ name: 'responsavel', emailAddress: emailAlertas, useCommonAlertSchema: true }]
  }
}

var acoesAlerta = empty(emailAlertas) ? {} : { actionGroups: [grupoAlerta.id] }

// Batimento: o coletor escreve a cabeça de cada organização no log a cada hora. Três horas sem
// nenhuma linha = coletor parado ou ancoragem suprimida (achado A1).
resource alertaBatimento 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {
  name: '${prefixo}-ancora-sem-batimento'
  location: local
  properties: {
    displayName: 'GovernorWeb: âncora da trilha de auditoria parou'
    description: 'Nenhuma linha gw-ancora-v1 do coletor nas últimas 3 horas.'
    severity: 1
    enabled: true
    scopes: [logsId]
    evaluationFrequency: 'PT1H'
    windowSize: 'PT3H'
    criteria: {
      allOf: [
        {
          query: 'ContainerAppConsoleLogs | where ContainerAppName == "${nomeColetor}" | where Log contains "gw-ancora-v1"'
          timeAggregation: 'Count'
          operator: 'LessThan'
          threshold: 1
          failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
        }
      ]
    }
    actions: acoesAlerta
  }
}

// Divergência na cadeia, falha ao ancorar ou anomalia no armazenamento da âncora.
resource alertaDivergencia 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {
  name: '${prefixo}-ancora-divergencia'
  location: local
  properties: {
    displayName: 'GovernorWeb: divergência ou falha na âncora da trilha de auditoria'
    description: 'O coletor registrou divergência na cadeia, falha ao gravar a âncora ou anomalia no Blob.'
    severity: 0
    enabled: true
    scopes: [logsId]
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: 'ContainerAppConsoleLogs | where ContainerAppName == "${nomeColetor}" | where Log contains "\\"nivel\\":\\"erro\\"" | where Log contains "cadeia de auditoria" or Log contains "ncora de auditoria" or Log contains "ncoras do Blob" or Log contains "coletor não iniciou"'
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
          failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
        }
      ]
    }
    actions: acoesAlerta
  }
}

// Mexida no armazenamento que o coletor nunca faz: exclusão, política, cópia, ou gravação por
// outra identidade que não a do coletor.
resource alertaArmazenamento 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {
  name: '${prefixo}-ancora-armazenamento'
  location: local
  properties: {
    displayName: 'GovernorWeb: operação inesperada no armazenamento da âncora'
    description: 'Exclusão, cópia ou gravação por identidade que não é o coletor no container da âncora (mudança de política e da trava: alerta do Activity Log).'
    severity: 0
    enabled: true
    scopes: [logsId]
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: 'StorageBlobLogs | where AccountName == "${nomeConta}" | where StatusCode < 400 | where OperationName !in ("GetBlob", "GetBlobProperties", "ListBlobs", "PutBlob") or (OperationName == "PutBlob" and RequesterObjectId != "${coletorPrincipalId}")'
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
          failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
        }
      ]
    }
    actions: acoesAlerta
  }
}

// Organização que tinha batimento nas últimas 24 horas e parou há mais de 3 (a ancoragem dela foi
// suprimida sem parar o coletor).
resource alertaBatimentoOrganizacao 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {
  name: '${prefixo}-ancora-organizacao-sem-batimento'
  location: local
  properties: {
    displayName: 'GovernorWeb: organização sem batimento da âncora'
    description: 'Uma organização com âncora nas últimas 24 horas não aparece no log há mais de 3 horas.'
    severity: 1
    enabled: true
    scopes: [logsId]
    evaluationFrequency: 'PT1H'
    windowSize: 'P1D'
    criteria: {
      allOf: [
        {
          query: 'ContainerAppConsoleLogs | where ContainerAppName == "${nomeColetor}" | where Log contains "gw-ancora-v1" | extend org = extract("\\"organizacaoId\\":\\"([0-9a-f-]{36})\\"", 1, Log) | where isnotempty(org) | summarize ultima = max(TimeGenerated) by org | where ultima < ago(3h)'
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
          failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
        }
      ]
    }
    actions: acoesAlerta
  }
}

// Plano de controle: mudança ou exclusão da política de imutabilidade, da trava ou da conta.
resource alertaPlanoDeControle 'Microsoft.Insights/activityLogAlerts@2020-10-01' = {
  name: '${prefixo}-ancora-plano-de-controle'
  location: 'global'
  properties: {
    description: 'Política de imutabilidade, trava, configuração da conta da âncora ou atribuição de papel no resource group alterada ou apagada.'
    enabled: true
    scopes: [resourceGroup().id]
    condition: {
      allOf: [
        { field: 'category', equals: 'Administrative' }
        {
          anyOf: [
            { field: 'operationName', equals: 'Microsoft.Storage/storageAccounts/blobServices/containers/immutabilityPolicies/write' }
            { field: 'operationName', equals: 'Microsoft.Storage/storageAccounts/blobServices/containers/immutabilityPolicies/delete' }
            { field: 'operationName', equals: 'Microsoft.Storage/storageAccounts/blobServices/containers/immutabilityPolicies/extend/action' }
            { field: 'operationName', equals: 'Microsoft.Storage/storageAccounts/delete' }
            { field: 'operationName', equals: 'Microsoft.Storage/storageAccounts/write' }
            { field: 'operationName', equals: 'Microsoft.Authorization/roleAssignments/write' }
            { field: 'operationName', equals: 'Microsoft.Authorization/locks/delete' }
          ]
        }
      ]
    }
    actions: { actionGroups: empty(emailAlertas) ? [] : [{ actionGroupId: grupoAlerta.id }] }
  }
}

output urlContainer string = '${conta.properties.primaryEndpoints.blob}${nomeContainer}'
output nomeConta string = conta.name
