# Permissões pedidas aos tenants monitorados

Toda permissão que o GovernorWeb pede está nesta tabela, com o motivo e como revogar. Se uma permissão não está aqui, o código não deve usá-la.

Regra geral: **só leitura**. Nenhuma permissão listada permite criar, alterar ou apagar recursos, usuários ou configurações.

## Microsoft Graph (permissões de aplicação)

| Permissão | Para quê | Módulo | Como revogar |
| --- | --- | --- | --- |
| `User.Read.All` | Usuários, convidados, situação, cargo, matrícula e licenças atribuídas | M2 | Entra ID > Enterprise applications > GovernorWeb > Permissions (ou remover o app do tenant) |
| `Group.Read.All` | Grupos e membros | M2 | Idem |
| `RoleManagement.Read.Directory` | Roles do diretório atribuídas (ativas). Desde a v0.3.0-alpha.2, também quais atribuições ativas são ativação do PIM (`roleAssignmentScheduleInstances`, `assignmentType` Activated; sem Entra ID P2 o conector segue sem essa informação), para o drift não tratar cada ativação como role nova. Sem permissão nova | M2, M4, M8 | Idem |
| `RoleEligibilitySchedule.Read.Directory` | Roles elegíveis no PIM (opcional; exige Entra ID P2) | M2, M4 | Idem |
| `AuditLog.Read.All` | Último login (`signInActivity`), relatório de registro de MFA, logs de login e auditoria do diretório (exige Entra ID P1 para logins). Desde a v0.3.0-alpha.1, os mesmos logs alimentam as detecções (role atribuída e permissões de consentimento vêm da auditoria), sem permissão nova | M2, M3, M4, M12 | Idem |
| `Organization.Read.All` | Nomes das licenças (`subscribedSkus`) | M2 | Idem |
| `Application.Read.All` | Registros de aplicativo e service principals: nome, donos e **metadados** das credenciais (tipo, nome, início, fim). O Graph não devolve o valor de segredos e devolve o `key` dos certificados como nulo em listagens; mesmo assim, o coletor só copia tipo, nome, início e fim (descarta `key` e o `hint` dos segredos), com teste garantindo isso | M11 | Idem |
| `Device.Read.All` | Devices do Entra ID (sistema, tipo de vínculo, conformidade, último login) e donos registrados | M13 | Idem |
| `DeviceManagementManagedDevices.Read.All` | Devices do Intune: criptografia, estado de conformidade e último sync (opcional; exige licença Intune) | M13 | Idem |
| `Policy.Read.All` | Configuração de segurança do tenant (v0.4.0-alpha.1): padrões de segurança, políticas de acesso condicional (nome, estado, alvos e controles; de usuários, grupos e contas excluídos guarda só a **contagem**), política de autorização (registro de apps, consentimento, convites e papel de convidado), fluxo de consentimento do administrador e política de métodos de autenticação. Só leitura: a permissão não altera política nenhuma | M7 | Idem |
| `Domain.Read.All` | Domínios do tenant: verificado, federado e validade da senha, para a regra de expiração de senha (v0.4.0-alpha.1) | M7 | Idem |

Sem a licença P1/P2 (ou sem Intune), as partes que dependem dela não são coletadas e aparecem como aviso no resumo da coleta; o restante segue normalmente. O mesmo vale para a configuração do tenant (M7): cada parte (acesso condicional, autorização, métodos, domínios...) sem permissão vira aviso e as regras dela ficam **não avaliadas** na tela de postura — nunca "conformes" por falta de dado, e a constatação que já estava aberta continua aberta. O app usa **certificado** (sem client secret): o administrador do tenant aprova o consentimento pelo link do cartão do conector.

## Azure (RBAC)

| Role | Escopo | Para quê | Como revogar |
| --- | --- | --- | --- |
| _(entra na Fase 1d)_ | Root management group | | Remover a atribuição de role do service principal |

## Integrações de saída (destinos do próprio cliente, v0.3.0-alpha.5)

Não são tenants monitorados: são os sistemas para onde o GovernorWeb avisa. Nada aqui lê dados do cliente.

| Permissão | Onde | Para quê | Como revogar |
| --- | --- | --- | --- |
| *Monitoring Metrics Publisher* para a identidade gerenciada do coletor | Só na DCR `<prefixo>-dcr-alertas` (canal Sentinel) | Enviar alertas à tabela `GovernorWebAlertas_CL`. Não lê o workspace nem grava em outra tabela | Remover a atribuição de role na DCR (ou implantar com `GW_ALERTA_SENTINEL` vazio e apagar a DCR) |
| Conta SMTP (caixa de serviço com SMTP AUTH) | Servidor de e-mail do cliente | Enviar o e-mail do alerta | Desabilitar o SMTP AUTH da caixa ou trocar a senha |
| Conta de integração com token de API | Projeto do Jira | Procurar e criar chamados no projeto configurado | Revogar o token em id.atlassian.com ou tirar a conta do projeto |
| Usuário de integração (`itil` ou papel próprio) | Tabelas `incident` (leitura e criação) e `sys_user_group` (leitura) do ServiceNow | Procurar (por `correlation_id`) e criar incidentes; resolver o grupo de atribuição pelo nome. Sem leitura em `incident`, a deduplicação não funciona | Desativar o usuário ou tirar o papel |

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
| `cloud-identity.policies.readonly` | Configuração de segurança do Workspace pela Policy API (v0.4.0-alpha.1): imposição da 2SV e métodos permitidos, confiança no dispositivo, senha, duração da sessão, recuperação de conta de super administrador, apps menos seguros e apps de terceiros não configurados. Guarda só os tipos usados pelas regras e só valores simples | M7 | Idem |

Os dois escopos de devices usam um **token separado**, pedido com os dois juntos: se algum deles não for autorizado na delegação, a coleta de identidade segue normal e o inventário de devices inteiro fica de fora, com aviso no resumo (o que já estava salvo não é apagado). A leitura pede só os campos usados (`fields=`): IMEI, número de série, MAC e apps instalados não são trafegados.

O escopo da Policy API também usa **token próprio**: sem ele (ou se o administrador delegado não for **super administrador**, exigência do Google para essa API), a coleta segue, as regras de configuração do Google ficam não avaliadas e o resumo mostra um aviso.

A delegação usa um administrador do domínio informado no conector (`sub` do token) apenas para ler; nenhum escopo permite escrita.

### Federação sem chave (coletor no Azure, issue #21)

| Acesso | Para quê | Como revogar |
| --- | --- | --- |
| Pool e provedor OIDC de *Workload Identity Federation* aceitando só a identidade gerenciada do coletor (*attribute condition* obrigatória no `sub` e no `tid`) | Trocar o token do Entra do coletor por um token federado (`POST sts.googleapis.com/v1/token`) | IAM > Workload Identity Federation: desativar o provedor ou o pool |
| Papel customizado só com `iam.serviceAccounts.signJwt` (ou *Service Account Token Creator*) na service account, só para o principal da identidade do coletor | Assinar a asserção da delegação com a chave gerenciada pelo Google (`POST iamcredentials.googleapis.com/.../serviceAccounts/<sa>:signJwt`) | IAM da service account: remover o papel do principal |
| App do Entra usado como audiência, com *Assignment required* e só a identidade do coletor atribuída | Emitir o token que o provedor do pool aceita | Enterprise applications: remover a atribuição ou apagar o app |

A allowlist só deixa passar `signJwt` com uma asserção de delegação: emissor service account, audiência `https://oauth2.googleapis.com/token`, só a lista exata de escopos somente leitura desta página, emissor igual à service account do caminho e validade de até 1 hora ancorada no relógio. Pedir assinatura de outro JWT (outra audiência, escopo de escrita, campo extra) é bloqueado antes de sair, e `generateAccessToken`, `signBlob` e outros métodos do IAM Credentials não estão liberados.

## Azure DevOps

O conector usa **o mesmo app multi-tenant** do conector Microsoft, com o mesmo certificado, pedindo um token para o recurso do Azure DevOps (`499b84ac-1321-427f-aa17-267ca6975798/.default`). Não há PAT pessoal nem permissão nova no Graph. O acesso é dado **dentro da organização do DevOps**, ao service principal do app:

| Acesso | Para quê | Módulo | Como revogar |
| --- | --- | --- | --- |
| Service principal do app adicionado em *Organization settings > Users*, nível **Stakeholder** | Existir na organização (pré-requisito para qualquer chamada) | M1 | Organization settings > Users: remover o service principal |
| Leitura de usuários e licenças (`GET vsaex.dev.azure.com/{org}/_apis/userentitlements`) | Usuários, nível de acesso, situação da licença, data de criação e último acesso | M2, M4 | Idem |
| Leitura do Graph do DevOps (`GET vssps.dev.azure.com/{org}/_apis/graph/groups` e `.../graph/Memberships/{grupo}`) | Grupos de segurança do próprio DevOps, membros diretos, quem é *Project Collection Administrator* ou *Project Administrator* e os grupos do Entra aninhados nesses grupos | M2, M4 | Idem |
| Permissão **View audit log** (*Organization settings > Permissions*, num grupo que contenha o service principal) e auditoria ligada na organização (*Organization settings > Policies > Log Audit Events*) **(opcional)** | Log de auditoria da organização na timeline (`GET auditservice.dev.azure.com/{org}/_apis/audit/auditlog`): quem mudou grupo, permissão, política ou criou PAT | M3 | Remover o service principal do grupo que tem *View audit log*. Sem essa permissão, a coleta segue e registra um aviso |

Só GET passa pela allowlist nesses hosts, e o teste de escrita bloqueada cobre alterar licença, remover usuário, adicionar membro a grupo, criar grupo, criar ou revogar PAT e criar ou apagar *stream* de auditoria. Do log de auditoria entram só metadados (ação, área, ator, IP, projeto, tipo de autenticação); o campo `data` de cada entrada não é copiado.

> **A confirmar no teste em laboratório (#33):** qual o menor privilégio com que o service principal consegue listar *todos* os usuários e grupos. Se o nível Stakeholder não bastar, a opção preferida é dar permissão de leitura na coleção (*View instance-level information*) antes de qualquer grupo administrativo. **Não** adicione o service principal a *Project Collection Administrators*.

**Grupos do Entra e vínculo com a pessoa (#43):**

- Quem é admin por um grupo do Entra aninhado no *Project Collection Administrators* ou num *Project Administrators* recebe o papel privilegiado. O cálculo usa os membros diretos que o conector Microsoft **do mesmo tenant** já coletou (um nível) e roda depois da coleta de qualquer um dos dois. Sem conector Microsoft desse tenant, só os membros diretos do DevOps contam.
- Conta com origem `aad` é ligada à pessoa pela conta do Entra com o mesmo objectId (`originId`), não pelo e-mail. Se o conector Microsoft do tenant existe e o objectId não está nele, a conta fica sem pessoa (não cai para o e-mail). Sem conector Microsoft do tenant, vale o e-mail.
- Conta `msa` (Microsoft pessoal) nunca é unificada automaticamente, mesmo com e-mail igual ao de alguém da empresa. O vínculo, se fizer sentido, é manual.
- Enquanto o conector Microsoft do tenant não concluiu a primeira coleta, vale o e-mail. Depois dela, conta ativa com objectId que não existe no Entra vira a constatação **Conta do Azure DevOps sem identidade no Entra** (crítica se for admin).
- **Limite:** o conector Microsoft lê membros dos primeiros 500 grupos. Grupo do Entra citado num grupo de admin do DevOps que não foi lido (ou veio sem membros) vira a constatação **Grupo do Entra em grupo de admin do DevOps sem membros lidos**, para ninguém ficar admin sem aparecer. Acima de 500 grupos do Entra num mesmo grupo de admin, só os 500 primeiros entram, com aviso na coleta.

Metadados de PATs (`tokenadmin`) ficaram de fora: a API exige administrador da coleção, o que contraria o menor privilégio. Se entrar no futuro, será opcional e desligado por padrão.

## AD on-premises

| Acesso | Para quê | Módulo | Como revogar |
| --- | --- | --- | --- |
| _(entra na Fase 1b)_ | | | Desabilitar a conta de serviço do coletor |

## Permissões da própria plataforma no Azure

Não são permissões nos tenants monitorados: são as que a implantação de referência cria para o GovernorWeb funcionar.

| Quem | Permissão | Escopo | Para quê | Como revogar |
| --- | --- | --- | --- | --- |
| Identidade gerenciada `<prefixo>-id` | Key Vault Secrets User | Cada segredo da web (`database-url`, NextAuth, TOTP, login Entra), nunca o cofre inteiro | Ler os segredos da web. A conexão do coletor (`database-url-coletor`) e as chaves dos tenants ficam fora | Remover a atribuição de role no segredo |
| Identidade gerenciada `<prefixo>-id` | AcrPull (se houver ACR) | Registro de containers | Baixar as imagens sem senha | Remover a atribuição de role no ACR |
| Identidade gerenciada `<prefixo>-id` | Storage Blob Data Reader | Só o container `ancora-auditoria` da conta de armazenamento da âncora | Testemunha da âncora na tela de Configurações (v0.2.0-alpha.9): listar as âncoras e recalcular a cadeia sem passar pelo coletor. Só leitura: não grava, não apaga e não altera a política | Remover a atribuição de role no container (a tela passa a mostrar "não foi possível conferir") |
| Identidade gerenciada `<prefixo>-coletor-id` | Key Vault Secrets User | Cada segredo do coletor (`database-url-coletor`, `gw-*`) | Conectar ao banco com a role própria do coletor e ler as credenciais dos tenants. Nunca a `database-url` da web nem os segredos do login | Remover a atribuição de role no segredo |
| Identidade gerenciada `<prefixo>-coletor-id` | Storage Blob Data Contributor | Só o container `ancora-auditoria` da conta de armazenamento da âncora | Gravar e conferir a âncora externa da trilha de auditoria (E1). Com a imutabilidade por versão, nenhuma versão gravada pode ser alterada nem apagada antes do fim da retenção; um PUT sobre um blob existente cria versão nova (a original continua), e a verificação acusa isso. O papel não altera a política (plano de controle) | Remover a atribuição de role no container (o coletor passa a falhar ao ancorar, e a tela avisa) |
| Quem roda o deploy | Contributor + User Access Administrator (ou Owner) | Resource group | Criar os recursos e as atribuições acima | Remover após a implantação, se for uma conta de uso pontual |
