// GovernorWeb — base comum das duas implantações (Container Apps e Web App)
//
// Rede privada, NAT Gateway (saída com IP fixo), Key Vault com RBAC e endpoint privado,
// PostgreSQL Flexible Server sem acesso público, identidade gerenciada, Log Analytics
// e diagnóstico. A camada de aplicação fica nos templates de cima.

@description('Prefixo curto para os nomes dos recursos.')
param prefixo string

@description('Região.')
param local string

@description('Delegação da sub-rede da aplicação: Container Apps ou App Service.')
@allowed(['Microsoft.App/environments', 'Microsoft.Web/serverFarms'])
param delegacaoAplicacao string

@description('Login do administrador do PostgreSQL.')
param postgresAdminLogin string

@secure()
@description('Senha do administrador do PostgreSQL.')
param postgresAdminSenha string

@description('Nome de um Azure Container Registry no mesmo resource group (opcional). A identidade recebe AcrPull.')
param acrNome string = ''

@description('Nome da identidade gerenciada da aplicação (criada no template de cima).')
param identidadeNome string

@description('Nome da identidade gerenciada do coletor (opcional). Recebe só AcrPull aqui; o acesso aos segredos é por segredo, no módulo segredos.')
param identidadeColetorNome string = ''

var sufixo = uniqueString(resourceGroup().id, prefixo)
var nomeKeyVault = nomeCofre(prefixo, sufixo)

@export()
func nomeCofre(prefixo string, sufixo string) string => take('${prefixo}kv${sufixo}', 24)

// ─── Observabilidade ─────────────────────────────────────────────────────────

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${prefixo}-logs'
  location: local
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 90
  }
}

// ─── Identidade da aplicação ─────────────────────────────────────────────────

resource identidade 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: identidadeNome
}

// ─── Saída para a internet com IP fixo ───────────────────────────────────────
// Redes novas no Azure não têm saída padrão. O NAT Gateway dá saída controlada
// e um IP fixo, que depois pode ser liberado em firewalls de terceiros.
// Vale para a aplicação (Container Apps com workload profiles ou Web App) e para a migração.

resource ipSaida 'Microsoft.Network/publicIPAddresses@2024-05-01' = {
  name: '${prefixo}-ip-saida'
  location: local
  sku: { name: 'Standard' }
  properties: { publicIPAllocationMethod: 'Static' }
}

resource nat 'Microsoft.Network/natGateways@2024-05-01' = {
  name: '${prefixo}-nat'
  location: local
  sku: { name: 'Standard' }
  properties: {
    idleTimeoutInMinutes: 4
    publicIpAddresses: [{ id: ipSaida.id }]
  }
}

// ─── Segmentação dentro da VNet ──────────────────────────────────────────────
// Banco e Key Vault aceitam conexão só de quem precisa, não da VNet inteira
// (nem de redes que venham a ser conectadas por peering).

var faixaAplicacao = '10.40.0.0/23'
var faixaBanco = '10.40.2.0/24'
var faixaMigracao = '10.40.4.0/24'

resource nsgBanco 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: '${prefixo}-nsg-banco'
  location: local
  properties: {
    securityRules: [
      {
        name: 'postgres-da-aplicacao-e-migracao'
        properties: {
          priority: 100
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefixes: [faixaAplicacao, faixaMigracao]
          sourcePortRange: '*'
          destinationAddressPrefix: faixaBanco
          destinationPortRange: '5432'
        }
      }
      {
        // Tráfego interno do próprio serviço gerenciado (alta disponibilidade, réplicas).
        name: 'interno-da-subrede'
        properties: {
          priority: 110
          direction: 'Inbound'
          access: 'Allow'
          protocol: '*'
          sourceAddressPrefix: faixaBanco
          sourcePortRange: '*'
          destinationAddressPrefix: faixaBanco
          destinationPortRange: '*'
        }
      }
      {
        name: 'nega-resto-da-vnet'
        properties: {
          priority: 4000
          direction: 'Inbound'
          access: 'Deny'
          protocol: '*'
          sourceAddressPrefix: 'VirtualNetwork'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '*'
        }
      }
    ]
  }
}

resource nsgEndpoints 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: '${prefixo}-nsg-endpoints'
  location: local
  properties: {
    securityRules: [
      {
        name: 'keyvault-da-aplicacao'
        properties: {
          priority: 100
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefix: faixaAplicacao
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '443'
        }
      }
      {
        name: 'nega-resto-da-vnet'
        properties: {
          priority: 4000
          direction: 'Inbound'
          access: 'Deny'
          protocol: '*'
          sourceAddressPrefix: 'VirtualNetwork'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '*'
        }
      }
    ]
  }
}

// ─── Rede ────────────────────────────────────────────────────────────────────

resource rede 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: '${prefixo}-vnet'
  location: local
  properties: {
    addressSpace: { addressPrefixes: ['10.40.0.0/16'] }
    subnets: [
      {
        name: 'aplicacao'
        properties: {
          addressPrefix: faixaAplicacao
          delegations: [{ name: 'aplicacao', properties: { serviceName: delegacaoAplicacao } }]
          natGateway: { id: nat.id }
          defaultOutboundAccess: false
        }
      }
      {
        name: 'banco'
        properties: {
          addressPrefix: faixaBanco
          networkSecurityGroup: { id: nsgBanco.id }
          delegations: [{ name: 'postgres', properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' } }]
          defaultOutboundAccess: false
        }
      }
      {
        name: 'endpoints'
        properties: {
          addressPrefix: '10.40.3.0/24'
          networkSecurityGroup: { id: nsgEndpoints.id }
          privateEndpointNetworkPolicies: 'Enabled'
          defaultOutboundAccess: false
        }
      }
      {
        // Execução das migrações (Azure Container Instances), uma vez por versão.
        name: 'migracao'
        properties: {
          addressPrefix: faixaMigracao
          delegations: [{ name: 'aci', properties: { serviceName: 'Microsoft.ContainerInstance/containerGroups' } }]
          natGateway: { id: nat.id }
          defaultOutboundAccess: false
        }
      }
    ]
  }
}

resource dnsPostgres 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: '${prefixo}.private.postgres.database.azure.com'
  location: 'global'
}

resource dnsPostgresLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = {
  parent: dnsPostgres
  name: 'vnet'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: { id: rede.id }
  }
}

resource dnsKeyVault 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: 'privatelink.vaultcore.azure.net'
  location: 'global'
}

resource dnsKeyVaultLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = {
  parent: dnsKeyVault
  name: 'vnet'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: { id: rede.id }
  }
}

// ─── Key Vault ───────────────────────────────────────────────────────────────

resource cofre 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: nomeKeyVault
  location: local
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
    publicNetworkAccess: 'Disabled'
    networkAcls: { defaultAction: 'Deny', bypass: 'None' }
  }
}

resource endpointCofre 'Microsoft.Network/privateEndpoints@2024-05-01' = {
  name: '${prefixo}-kv-pe'
  location: local
  properties: {
    subnet: { id: '${rede.id}/subnets/endpoints' }
    privateLinkServiceConnections: [
      {
        name: 'keyvault'
        properties: { privateLinkServiceId: cofre.id, groupIds: ['vault'] }
      }
    ]
  }
}

resource endpointCofreDns 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = {
  parent: endpointCofre
  name: 'padrao'
  properties: {
    privateDnsZoneConfigs: [{ name: 'vault', properties: { privateDnsZoneId: dnsKeyVault.id } }]
  }
}

// Leitura de segredos: atribuída por segredo no módulo `segredos` (web e coletor separados),
// nunca no cofre inteiro. Ver ameaça T30 em docs/threat-model.md.

// ─── Registro de imagens (opcional) ──────────────────────────────────────────

var roleAcrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d'

resource registro 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = if (!empty(acrNome)) {
  name: acrNome
}

resource acessoRegistro 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(acrNome)) {
  name: guid(resourceGroup().id, acrNome, identidade.id, roleAcrPull)
  scope: registro
  properties: {
    principalId: identidade.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleAcrPull)
  }
}

resource identidadeColetor 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = if (!empty(identidadeColetorNome)) {
  name: empty(identidadeColetorNome) ? 'nenhuma' : identidadeColetorNome
}

resource acessoRegistroColetor 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(acrNome) && !empty(identidadeColetorNome)) {
  name: guid(resourceGroup().id, acrNome, identidadeColetorNome, roleAcrPull)
  scope: registro
  properties: {
    principalId: identidadeColetor!.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleAcrPull)
  }
}

// ─── PostgreSQL ──────────────────────────────────────────────────────────────

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: '${prefixo}-pg-${sufixo}'
  location: local
  sku: { name: 'Standard_B1ms', tier: 'Burstable' }
  properties: {
    version: '16'
    administratorLogin: postgresAdminLogin
    administratorLoginPassword: postgresAdminSenha
    storage: { storageSizeGB: 32, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: 14, geoRedundantBackup: 'Disabled' }
    network: {
      delegatedSubnetResourceId: '${rede.id}/subnets/banco'
      privateDnsZoneArmResourceId: dnsPostgres.id
      publicNetworkAccess: 'Disabled'
    }
    // Autenticação Entra no banco fica desligada até existir um administrador Entra definido.
    authConfig: { activeDirectoryAuth: 'Disabled', passwordAuth: 'Enabled' }
  }
  dependsOn: [dnsPostgresLink]
}

// TLS obrigatório e versão mínima 1.2.
resource postgresTls 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: postgres
  name: 'require_secure_transport'
  properties: { value: 'ON', source: 'user-override' }
}

resource postgresTlsVersao 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: postgres
  name: 'ssl_min_protocol_version'
  properties: { value: 'TLSv1.2', source: 'user-override' }
  dependsOn: [postgresTls]
}

resource banco 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: postgres
  name: 'governorweb'
}

// ─── Diagnóstico (Key Vault e PostgreSQL → Log Analytics) ───────────────────

resource diagnosticoCofre 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: 'para-log-analytics'
  scope: cofre
  properties: {
    workspaceId: logs.id
    logs: [{ categoryGroup: 'audit', enabled: true }]
    metrics: [{ category: 'AllMetrics', enabled: true }]
  }
}

resource diagnosticoPostgres 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: 'para-log-analytics'
  scope: postgres
  properties: {
    workspaceId: logs.id
    logs: [{ categoryGroup: 'allLogs', enabled: true }]
    metrics: [{ category: 'AllMetrics', enabled: true }]
  }
}

// ─── Saídas ──────────────────────────────────────────────────────────────────

output logsId string = logs.id
output logsNome string = logs.name
output cofreNome string = cofre.name
output cofreUri string = cofre.properties.vaultUri
output redeId string = rede.id
output subnetAplicacaoId string = '${rede.id}/subnets/aplicacao'
output subnetMigracaoId string = '${rede.id}/subnets/migracao'
output postgresHost string = postgres.properties.fullyQualifiedDomainName
output acrServidor string = empty(acrNome) ? '' : registro!.properties.loginServer
output ipSaida string = ipSaida.properties.ipAddress
// Observação: quem usa qualquer saída deste módulo espera o módulo inteiro terminar
// (inclusive a permissão no Key Vault e o DNS privado) antes de criar a aplicação.
