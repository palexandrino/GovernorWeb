# Permissões pedidas aos tenants monitorados

Toda permissão que o GovernorWeb pede está nesta tabela, com o motivo e como revogar. Se uma permissão não está aqui, o código não deve usá-la.

Regra geral: **só leitura**. Nenhuma permissão listada permite criar, alterar ou apagar recursos, usuários ou configurações.

## Microsoft Graph (permissões de aplicação)

| Permissão | Para quê | Módulo | Como revogar |
| --- | --- | --- | --- |
| _(entra na Fase 1a)_ | | | Entra ID > Enterprise applications > GovernorWeb > Permissions |

## Azure (RBAC)

| Role | Escopo | Para quê | Como revogar |
| --- | --- | --- | --- |
| _(entra na Fase 1d)_ | Root management group | | Remover a atribuição de role do service principal |

## Google Workspace (escopos de domain-wide delegation)

| Escopo | Para quê | Módulo | Como revogar |
| --- | --- | --- | --- |
| _(entra na Fase 1a)_ | | | Admin Console > Segurança > Controles de API > Delegação em todo o domínio |

## Azure DevOps

| Acesso | Para quê | Módulo | Como revogar |
| --- | --- | --- | --- |
| _(entra na Fase 1b)_ | | | Organization settings > Users: remover o service principal |

## AD on-premises

| Acesso | Para quê | Módulo | Como revogar |
| --- | --- | --- | --- |
| _(entra na Fase 1b)_ | | | Desabilitar a conta de serviço do coletor |

## Permissões da própria plataforma no Azure

Não são permissões nos tenants monitorados: são as que a implantação de referência cria para o GovernorWeb funcionar.

| Quem | Permissão | Escopo | Para quê | Como revogar |
| --- | --- | --- | --- | --- |
| Identidade gerenciada `<prefixo>-id` | Key Vault Secrets User | Key Vault da plataforma | Ler os segredos da aplicação (banco, NextAuth, TOTP, login Entra) | Remover a atribuição de role no Key Vault |
| Identidade gerenciada `<prefixo>-id` | AcrPull (se houver ACR) | Registro de containers | Baixar as imagens sem senha | Remover a atribuição de role no ACR |
| Quem roda o deploy | Contributor + User Access Administrator (ou Owner) | Resource group | Criar os recursos e as duas atribuições acima | Remover após a implantação, se for uma conta de uso pontual |
