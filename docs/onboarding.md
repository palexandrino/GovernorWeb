# Onboarding: conectar um tenant de laboratório

Passo a passo para ligar o GovernorWeb a um tenant Microsoft e a um Google Workspace **de laboratório**, validar o acesso e conferir o resultado. Também é o roteiro do teste da issue #33.

> **Use só tenants de laboratório seus.** Nada de tenant de empregador ou de cliente durante o desenvolvimento (regra 6 do `CLAUDE.md`). Todas as permissões são de leitura e estão em [permissions.md](permissions.md), com o motivo e o jeito de revogar.

## 0. Antes de começar

| Item | Para quê |
| --- | --- |
| GovernorWeb rodando localmente (ver "Como rodar localmente" no README) com login de operador e MFA já funcionando | Painel e API |
| Coletor configurado (`cp coletor.env.example .env.coletor`) | Só o coletor recebe as chaves dos tenants |
| OpenSSL | Gerar o certificado do app Microsoft |
| Tenant Microsoft de laboratório com licença que inclua **Entra ID P1** (um trial do Microsoft 365 Business Premium ou E5 serve) | Logs de login e último login. Sem P1 a coleta funciona, com avisos |
| *(opcional)* Intune no mesmo trial e um device registrado | Criptografia e conformidade dos devices |
| *(opcional)* Google Workspace de laboratório (trial) e um projeto no Google Cloud | Conector Google |

Ao terminar, revogue tudo pelo que está em [permissions.md](permissions.md) se o laboratório for desativado.

## 1. Microsoft: app multi-tenant com certificado

### 1.1 Gerar o certificado (sem client secret)

```bash
openssl req -x509 -newkey rsa:3072 -sha256 -days 365 -nodes \
  -keyout gw-ms.key -out gw-ms.crt -subj "/CN=GovernorWeb coletor (lab)"
```

- `gw-ms.crt` (público) vai para o app registration.
- `gw-ms.key` (privado) vai só para o `.env.coletor`. Não versione, não mande por chat, apague quando o lab acabar.

### 1.2 Criar o app registration

No tenant onde o GovernorWeb "mora" (pode ser o próprio lab):

1. **Entra ID > App registrations > New registration**.
2. Nome: `GovernorWeb (lab)`. Tipo de conta: **Accounts in any organizational directory (multitenant)**. Sem redirect URI.
3. **Certificates & secrets > Certificates > Upload certificate**: envie `gw-ms.crt`. Não crie client secret.
4. **API permissions > Add a permission > Microsoft Graph > Application permissions**. Adicione as da tabela de [permissions.md](permissions.md#microsoft-graph-permissões-de-aplicação):
   `User.Read.All`, `Group.Read.All`, `RoleManagement.Read.Directory`, `AuditLog.Read.All`, `Organization.Read.All`, `Application.Read.All`, `Device.Read.All` e, se quiser, `RoleEligibilitySchedule.Read.Directory` (P2) e `DeviceManagementManagedDevices.Read.All` (Intune).
5. Anote o **Application (client) ID**.

Não é preciso clicar em "Grant admin consent" aqui: o consentimento é dado pelo link do conector (passo 3), no tenant monitorado.

### 1.3 Configurar o coletor

No `.env.coletor` (nunca no `.env` da web):

```bash
GW_MS_CLIENT_ID="<application (client) id>"
GW_MS_CERT_PEM="$(cat gw-ms.crt)"
GW_MS_KEY_PEM="$(cat gw-ms.key)"
```

No `.env` da web, `GW_MS_CLIENT_ID` também aparece, mas só para montar o link de consentimento (é um identificador público).

## 2. Google Workspace: service account com delegação

### 2.1 Projeto e service account

1. No Google Cloud, crie um projeto de laboratório e ative a **Admin SDK API**.
2. **IAM > Service accounts > Create**: `governorweb-lab`. Não dê nenhuma role de IAM no projeto: o acesso vem só da delegação.
3. Anote o **Unique ID** (numérico) e o e-mail da service account.
4. Crie uma chave e copie `client_email` e `private_key`. Se a política `iam.disableServiceAccountKeyCreation` da organização bloquear a criação, é o comportamento seguro esperado: libere só no projeto de laboratório ou espere a federação de identidade (#21), que elimina a chave.

### 2.2 Delegação em todo o domínio

No Admin Console: **Segurança > Acesso e controle de dados > Controles de API > Gerenciar delegação em todo o domínio > Adicionar novo**.

- ID do cliente: o **Unique ID** da service account.
- Escopos (separados por vírgula):

```text
https://www.googleapis.com/auth/admin.directory.user.readonly,https://www.googleapis.com/auth/admin.directory.group.readonly,https://www.googleapis.com/auth/admin.directory.group.member.readonly,https://www.googleapis.com/auth/admin.directory.rolemanagement.readonly,https://www.googleapis.com/auth/admin.reports.audit.readonly,https://www.googleapis.com/auth/admin.directory.device.mobile.readonly,https://www.googleapis.com/auth/admin.directory.device.chromeos.readonly
```

Os dois últimos (devices) são opcionais e usam token separado: sem eles a identidade é coletada e o inventário de devices fica de fora, com aviso.

### 2.3 Configurar o coletor

```bash
GW_GOOGLE_SA_EMAIL="governorweb-lab@<projeto>.iam.gserviceaccount.com"
GW_GOOGLE_SA_KEY_PEM="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

## 3. Criar os conectores no painel

Entre como **Admin** e vá em **Conectores > Novo conector**.

| Fonte | Campos | Depois de criar |
| --- | --- | --- |
| Microsoft | Nome e **Tenant ID** (GUID do tenant monitorado) | Clique em **Abrir consentimento do administrador do tenant**, entre com um Global Admin do lab e aceite. A tela da Microsoft lista exatamente as permissões do passo 1.2 |
| Google Workspace | Nome, **domínio** e **administrador delegado** (um super admin do lab, usado como `sub` do token só para leitura) | Nada: a delegação do passo 2.2 já autoriza |
| Azure DevOps | Nome, **organização** (o que vem depois de `dev.azure.com/`) e **Tenant ID** do Entra ligado à organização | Se o tenant ainda não tem o app, use o link de consentimento. Depois, em *Organization settings > Users > Add users*, procure o app pelo nome e adicione com nível **Stakeholder**. Ver [permissions.md](permissions.md#azure-devops) |

## 4. Validar

1. Suba o coletor: `npm run coletor` (ou `docker compose --profile coletor up -d coletor`). Em **Visão geral** o selo deve mostrar **coletor ativo**.
2. Em cada conector, clique em **Testar acesso**. O teste só pega o token e faz uma leitura. Se falhar, a mensagem (visível para Admin) diz o motivo:

| Mensagem | Causa provável |
| --- | --- |
| `AADSTS700027` / assinatura | Certificado no `.env.coletor` diferente do enviado ao app |
| `AADSTS7000229` / sem service principal | Consentimento do administrador não foi dado no tenant monitorado |
| 403 em uma parte | Permissão faltando ou sem licença (P1, P2, Intune): vira aviso, o resto segue |
| `unauthorized_client` (Google) | Unique ID ou escopos errados na delegação, ou a propagação ainda não terminou (pode levar alguns minutos) |

3. Rode **Coletar agora** e acompanhe no histórico do conector. A coleta deve terminar como **CONCLUIDA**, com contagens no resumo e eventuais avisos.

## 5. Conferir o resultado (roteiro do teste #33)

Marque cada item:

- [ ] **Pessoas**: as contas do mesmo usuário no Entra e no Google viram uma pessoa só (por matrícula ou e-mail).
- [ ] **Pessoa 360**: contas, roles, MFA, licenças, grupos, devices e timeline batem com o que o portal mostra.
- [ ] **Timeline**: logins recentes aparecem; cada consulta entra no log de auditoria da plataforma (tabela `registro_auditoria`, ação de consulta da timeline com os filtros usados). A tela de auditoria entra numa versão futura; por enquanto, confira com `SELECT acao, detalhes, criado_em FROM registro_auditoria ORDER BY seq DESC LIMIT 20;` usando a role dona.
- [ ] **Postura**: crie de propósito um admin sem MFA, um convidado antigo e um segredo de app vencendo em menos de 30 dias; depois de coletar, as constatações aparecem com a referência. Corrija na fonte, colete de novo e confira que ficam como resolvidas.
- [ ] **Aplicativos**: o segredo e o certificado criados aparecem com início e fim; o valor nunca aparece em lugar nenhum.
- [ ] **Devices**: o device registrado aparece ligado à pessoa; com Intune, a criptografia é preenchida.
- [ ] **Azure DevOps**: os usuários da organização aparecem como contas da mesma pessoa do Entra, com nível de acesso e último acesso. Desative uma conta de teste no Entra que siga ativa no DevOps: a constatação de conta órfã aparece (crítica se ela for *Project Collection Administrator*). Anote o menor privilégio que funcionou para o service principal.
- [ ] **Somente leitura**: nenhum log de auditoria do Entra ou do Google mostra alteração feita pelo app do GovernorWeb.
- [ ] **Revogação**: remova uma permissão (ex.: `Device.Read.All`), colete de novo e confira o aviso no resumo. Os devices já salvos **não** podem sumir.

Anote no PR do teste o que divergiu e abra issue para cada achado.

## 6. Desmontar o laboratório

1. Apague os conectores no painel (os eventos deles são apagados junto).
2. Microsoft: remova o app em **Enterprise applications** do tenant monitorado e apague o app registration. No Azure DevOps, remova o service principal em *Organization settings > Users*.
3. Google: remova a entrada da delegação e apague a chave ou a service account.
4. Apague `gw-ms.key`, `gw-ms.crt` e os valores do `.env.coletor`.
