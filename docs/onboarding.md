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
   `User.Read.All`, `Group.Read.All`, `RoleManagement.Read.Directory`, `AuditLog.Read.All`, `Organization.Read.All`, `Application.Read.All`, `Device.Read.All`, `Policy.Read.All`, `Domain.Read.All` e, se quiser, `RoleEligibilitySchedule.Read.Directory` (P2) e `DeviceManagementManagedDevices.Read.All` (Intune).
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
4. **No Azure, não crie chave:** siga a seção 2.4 (federação). Só para rodar o coletor na sua máquina, crie uma chave e copie `client_email` e `private_key`. Se a política `iam.disableServiceAccountKeyCreation` da organização bloquear a criação, é o comportamento seguro esperado: libere só no projeto de laboratório.

### 2.2 Delegação em todo o domínio

No Admin Console: **Segurança > Acesso e controle de dados > Controles de API > Gerenciar delegação em todo o domínio > Adicionar novo**.

- ID do cliente: o **Unique ID** da service account.
- Escopos (separados por vírgula):

```text
https://www.googleapis.com/auth/admin.directory.user.readonly,https://www.googleapis.com/auth/admin.directory.group.readonly,https://www.googleapis.com/auth/admin.directory.group.member.readonly,https://www.googleapis.com/auth/admin.directory.rolemanagement.readonly,https://www.googleapis.com/auth/admin.reports.audit.readonly,https://www.googleapis.com/auth/admin.directory.device.mobile.readonly,https://www.googleapis.com/auth/admin.directory.device.chromeos.readonly,https://www.googleapis.com/auth/cloud-identity.policies.readonly
```

Os dois de devices (`device.mobile` e `device.chromeos`) são opcionais e usam token separado: sem eles a identidade é coletada e o inventário de devices fica de fora, com aviso.

O último (`cloud-identity.policies.readonly`, postura do Workspace) também é opcional e tem token próprio. Para funcionar, a **Cloud Identity API** precisa estar ativada no projeto do Google Cloud da service account e o administrador informado no conector precisa ser **super administrador** (exigência do Google para a Policy API). Sem isso, as regras de configuração do Google aparecem como não avaliadas.

### 2.3 Configurar o coletor (só local, com chave)

```bash
GW_GOOGLE_SA_EMAIL="governorweb-lab@<projeto>.iam.gserviceaccount.com"
GW_GOOGLE_SA_KEY_PEM="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

### 2.4 Coletor no Azure sem chave (federação de identidade de carga de trabalho)

O coletor usa a própria identidade gerenciada: o Entra ID emite um token para ela, o STS do Google troca por um token federado e a service account assina a asserção da delegação com a chave que fica só no Google (`signJwt`). Nenhuma chave existe fora do Google.

1. **App do Entra que serve de audiência** (no tenant onde o coletor roda): crie um app registration `GovernorWeb Google (lab)` e defina o **Application ID URI** (ex.: `api://governorweb-google`). Em *Enterprise applications > Properties*, ligue **Assignment required = Yes**: sem isso, qualquer usuário do tenant consegue pedir token para essa audiência. Identidade gerenciada não aparece em *Users and groups* no portal, então atribua por PowerShell (Microsoft Graph):

```powershell
Connect-MgGraph -Scopes "AppRoleAssignment.ReadWrite.All","Application.Read.All"
$sp  = Get-MgServicePrincipal -Filter "appId eq '<APP_ID_DO_APP_GOVERNORWEB_GOOGLE>'"
$mi  = Get-MgServicePrincipal -Filter "displayName eq '<prefixo>-coletor-id'"
New-MgServicePrincipalAppRoleAssignment -ServicePrincipalId $mi.Id -PrincipalId $mi.Id -ResourceId $sp.Id -AppRoleId ([Guid]::Empty)
```

   Se a atribuição faltar, o Entra recusa o token da identidade com o erro `AADSTS501051` e o teste de acesso mostra que a identidade gerenciada não obteve token.
2. **Pool e provedor no Google Cloud** (*IAM > Workload Identity Federation*):
   - Pool `governorweb`, provedor OIDC `azure-coletor`.
   - **Issuer:** `https://sts.windows.net/<TENANT_ID>/` (confira o `iss` do token: pode ser `https://login.microsoftonline.com/<TENANT_ID>/v2.0`).
   - **Allowed audiences:** o Application ID URI do passo 1.
   - **Attribute mapping:** `google.subject = assertion.sub` (para identidade gerenciada, o `sub` é o *Object ID* dela).
   - **Attribute condition (obrigatória):** `assertion.sub == "<OBJECT_ID_DA_IDENTIDADE_DO_COLETOR>" && assertion.tid == "<TENANT_ID>"`. Sem ela, qualquer identidade do tenant que consiga um token para a audiência entra no pool.
3. **Permissão na service account:** ative a API **IAM Service Account Credentials**. Dê ao principal `principal://iam.googleapis.com/projects/<NÚMERO_DO_PROJETO>/locations/global/workloadIdentityPools/governorweb/subject/<OBJECT_ID_DA_IDENTIDADE>`, **só na service account** (nunca no projeto), um papel que permita o `signJwt`:
   - **Recomendado:** papel customizado só com a permissão `iam.serviceAccounts.signJwt` (o *Service Account Token Creator* também inclui `generateAccessToken`, `signBlob` e outras, que o GovernorWeb não usa e a allowlist bloqueia).
   - Alternativa: *Service Account Token Creator*.

   A barreira principal contra escrita continua sendo a delegação no Admin Console (2.2): autorize ali **apenas** os escopos `.readonly` listados.
4. **Implantação:** em vez de `GW_GOOGLE_SA_KEY_PEM`, exporte antes do `implantar.sh`:

```bash
export GW_GOOGLE_SA_EMAIL='governorweb-lab@<projeto>.iam.gserviceaccount.com'
export GW_GOOGLE_WIF_AUDIENCE='//iam.googleapis.com/projects/<NÚMERO>/locations/global/workloadIdentityPools/governorweb/providers/azure-coletor'
export GW_GOOGLE_WIF_RECURSO_ENTRA='api://governorweb-google'
```

O Bicep passa esses valores e o client ID da identidade do coletor como variáveis comuns (não são segredos) e **não grava chave do Google** no Key Vault. A delegação em todo o domínio (2.2) continua igual: o Unique ID da service account não muda.

5. **Conferir:** em *Conectores*, **Testar acesso** no conector Google. As mensagens apontam o passo que falta (token do Entra, STS ou permissão de `signJwt`).

6. **Migrando de chave** (ambiente que já rodou com `GW_GOOGLE_SA_KEY_PEM`): o deploy incremental não apaga o que existia, e o `implantar.sh` avisa se o segredo antigo continuar lá. Depois de conferir que a federação funciona:
   - apague a chave no Google (*IAM > Service accounts > <sa> > Keys*): é o passo que realmente a invalida;
   - apague o segredo do Key Vault: `az keyvault secret delete --vault-name <cofre> --name gw-google-sa-key-pem` (e `az keyvault secret purge`, se o cofre não tiver purge protection);
   - remova a atribuição *Key Vault Secrets User* da identidade do coletor nesse segredo (`az role assignment delete --assignee <principal-do-coletor> --scope <id-do-segredo>`).

## 3. Criar os conectores no painel

### 3.1 Autorizar o identificador (operador da plataforma)

Antes do cadastro, quem opera a instância autoriza cada tenant, domínio ou organização do DevOps para a organização que vai monitorá-lo. Sem isso o painel recusa o conector (e a coleta para, se a autorização for revogada depois). É o controle contra uma organização cadastrar o ambiente de outra na mesma instância (T38 em [threat-model.md](threat-model.md)).

O script usa a conexão da role dona do banco (`DATABASE_URL_MIGRATE`) e fica fora do painel de propósito. Cada autorização e revogação entra na auditoria da organização.

```bash
npm run autorizar -- --listar
npm run autorizar -- --organizacao <id-da-organização> --tipo MICROSOFT --identificador <tenant-id> --por "Seu nome" --motivo "lab"
npm run autorizar -- --organizacao <id-da-organização> --tipo GOOGLE --identificador lab.exemplo.com.br --por "Seu nome"
npm run autorizar -- --organizacao <id-da-organização> --tipo AZURE_DEVOPS --identificador minha-org --por "Seu nome"
npm run autorizar -- --revogar --tipo MICROSOFT --identificador <tenant-id> --por "Seu nome"
```

Regras:

- Use exatamente o formato do cadastro: **GUID** do tenant (não o domínio `.onmicrosoft.com`), **domínio primário** do Workspace (sem ponto final) e só o **nome** da organização do DevOps. O script recusa formatos errados.
- O **Azure DevOps** pede token no tenant do Entra ligado à organização, então esse tenant também precisa estar autorizado como `MICROSOFT` para a mesma organização (mesmo sem conector Microsoft).
- No Google, autorize só o **domínio primário** e confirme no Admin Console que ele é do cliente certo: a leitura cobre o cliente Workspace inteiro, com todos os domínios.
- Um identificador só pode estar autorizado para uma organização. **Para transferir:** o ADMIN da organização anterior remove o conector no painel, o operador revoga e autoriza para a nova.

**Atualizando de uma versão anterior à v0.2.0-alpha.4:** a migração autoriza os conectores que já existiam (motivo "revisar") e lista essas autorizações no log. Confira com `npm run autorizar -- --listar` se cada identificador é mesmo da organização que o cadastrou e revogue o que não for. Se o mesmo identificador estiver em duas organizações, a migração para e mostra quais: remova os conectores indevidos e rode de novo.

### 3.2 Cadastrar

Entre como **Admin** e vá em **Conectores > Novo conector**.

| Fonte | Campos | Depois de criar |
| --- | --- | --- |
| Microsoft | Nome e **Tenant ID** (GUID do tenant monitorado) | Clique em **Abrir consentimento do administrador do tenant**, entre com um Global Admin do lab e aceite. A tela da Microsoft lista exatamente as permissões do passo 1.2 |
| Google Workspace | Nome, **domínio** e **administrador delegado** (um super admin do lab, usado como `sub` do token só para leitura) | Nada: a delegação do passo 2.2 já autoriza |
| Azure DevOps | Nome, **organização** (o que vem depois de `dev.azure.com/`) e **Tenant ID** do Entra ligado à organização | Se o tenant ainda não tem o app, use o link de consentimento. Depois, em *Organization settings > Users > Add users*, procure o app pelo nome e adicione com nível **Stakeholder**. Para o log de auditoria (opcional), ligue *Policies > Log Audit Events* e dê **View audit log** a um grupo com o app. O tenant também precisa estar autorizado como `MICROSOFT` (seção 3.1). Ver [permissions.md](permissions.md#azure-devops) |

## 4. Validar

1. Suba o coletor: `npm run coletor` (ou `docker compose --profile coletor up -d coletor`). Em **Visão geral** o selo deve mostrar **coletor ativo**.
2. Em cada conector, clique em **Testar acesso**. O teste só pega o token e faz uma leitura. Se falhar, a mensagem (visível para Admin) diz o motivo:

| Mensagem | Causa provável |
| --- | --- |
| `AADSTS700027` / assinatura | Certificado no `.env.coletor` diferente do enviado ao app |
| `AADSTS7000229` / sem service principal | Consentimento do administrador não foi dado no tenant monitorado |
| 403 em uma parte | Permissão faltando ou sem licença (P1, P2, Intune): vira aviso, o resto segue |
| `unauthorized_client` (Google) | Unique ID ou escopos errados na delegação, ou a propagação ainda não terminou (pode levar alguns minutos) |

3. Rode **Coletar agora** e acompanhe no histórico do conector. A coleta deve terminar como **CONCLUIDA**, com contagens no resumo e eventuais avisos. Depois, escolha a **Coleta automática** do conector (diária, por exemplo): as próximas saem sozinhas, em seu nome, e aparecem como *Agendada* no histórico.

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
