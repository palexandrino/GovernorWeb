# Permissões pedidas aos tenants monitorados

Toda permissão que o GovernorWeb pede está nesta tabela, com o motivo e como revogar. Se uma permissão não está aqui, o código não deve usá-la.

Regra geral: **só leitura**. Nenhuma permissão listada permite criar, alterar ou apagar recursos, usuários ou configurações.

## Microsoft Graph (permissões de aplicação)

| Permissão | Para quê | Módulo | Como revogar |
| --- | --- | --- | --- |
| `User.Read.All` | Usuários, convidados, situação, cargo, matrícula e licenças atribuídas | M2 | Entra ID > Enterprise applications > GovernorWeb > Permissions (ou remover o app do tenant) |
| `Group.Read.All` | Grupos e membros | M2 | Idem |
| `RoleManagement.Read.Directory` | Roles do diretório atribuídas (ativas) | M2, M4 | Idem |
| `RoleEligibilitySchedule.Read.Directory` | Roles elegíveis no PIM (opcional; exige Entra ID P2) | M2, M4 | Idem |
| `AuditLog.Read.All` | Último login (`signInActivity`), relatório de registro de MFA, logs de login e auditoria do diretório (exige Entra ID P1 para logins) | M2, M3, M4 | Idem |
| `Organization.Read.All` | Nomes das licenças (`subscribedSkus`) | M2 | Idem |
| `Application.Read.All` | Registros de aplicativo e service principals: nome, donos e **metadados** das credenciais (tipo, nome, início, fim). O Graph não devolve o valor de segredos e devolve o `key` dos certificados como nulo em listagens; mesmo assim, o coletor só copia tipo, nome, início e fim (descarta `key` e o `hint` dos segredos), com teste garantindo isso | M11 | Idem |
| `Device.Read.All` | Devices do Entra ID (sistema, tipo de vínculo, conformidade, último login) e donos registrados | M13 | Idem |
| `DeviceManagementManagedDevices.Read.All` | Devices do Intune: criptografia, estado de conformidade e último sync (opcional; exige licença Intune) | M13 | Idem |

Sem a licença P1/P2 (ou sem Intune), as partes que dependem dela não são coletadas e aparecem como aviso no resumo da coleta; o restante segue normalmente. O app usa **certificado** (sem client secret): o administrador do tenant aprova o consentimento pelo link do cartão do conector.

## Azure (RBAC)

| Role | Escopo | Para quê | Como revogar |
| --- | --- | --- | --- |
| _(entra na Fase 1d)_ | Root management group | | Remover a atribuição de role do service principal |

## Google Workspace (escopos de domain-wide delegation)

| Escopo | Para quê | Módulo | Como revogar |
| --- | --- | --- | --- |
| `admin.directory.user.readonly` | Usuários, situação, 2SV, último login e unidade organizacional | M2, M4 | Admin Console > Segurança > Controles de API > Delegação em todo o domínio |
| `admin.directory.group.readonly` | Grupos | M2 | Idem |
| `admin.directory.group.member.readonly` | Membros dos grupos | M2 | Idem |
| `admin.directory.rolemanagement.readonly` | Roles de administrador e atribuições | M2, M4 | Idem |
| `admin.reports.audit.readonly` | Atividade de login e do console de administração (timeline) | M3 | Idem |
| `admin.directory.device.mobile.readonly` | Devices móveis (modelo, sistema, criptografia, último sync, e-mail do usuário) | M13 | Idem |
| `admin.directory.device.chromeos.readonly` | Chromebooks (modelo, versão, último sync, usuário anotado) | M13 | Idem |

Os dois escopos de devices usam um **token separado**, pedido com os dois juntos: se algum deles não for autorizado na delegação, a coleta de identidade segue normal e o inventário de devices inteiro fica de fora, com aviso no resumo (o que já estava salvo não é apagado). A leitura pede só os campos usados (`fields=`): IMEI, número de série, MAC e apps instalados não são trafegados.

A delegação usa um administrador do domínio informado no conector (`sub` do token) apenas para ler; nenhum escopo permite escrita.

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
