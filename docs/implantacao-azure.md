# Implantação no Azure

Há dois caminhos com o mesmo nível de segurança. Escolha um.

| | Container Apps (`containerapps.bicep`) | Web App (`webapp.bicep`) |
| --- | --- | --- |
| Serviço | Azure Container Apps, ambiente com workload profiles (perfil Consumption) | App Service Linux (Web App for Containers) |
| Custo base | Paga pelo uso da réplica | Plano B1 ou superior, ligado o tempo todo |
| Restrição de IP do painel | Ingress `ipSecurityRestrictions` | Access restrictions (padrão Deny; o SCM segue as mesmas regras) |
| Saída para a internet | NAT Gateway (IP fixo) | VNet Integration com "route all" e NAT Gateway (IP fixo) |
| Segredos | Secret com referência ao Key Vault | App setting `@Microsoft.KeyVault(...)` |
| Logs | Azure Monitor (diagnostic settings), sem chave do workspace | Diagnostic settings |
| Publicação básica (FTP/SCM com senha) | Não existe | Desligada no template |

Os dois usam a mesma base (`infra/azure/modulos/base.bicep`):

- **Rede:**
  - VNet com sub-redes sem saída padrão (`defaultOutboundAccess: false`).
  - NAT Gateway com IP público estático para a saída da aplicação e da migração.
  - NSGs:
    - o PostgreSQL aceita a porta 5432 só da aplicação e da migração;
    - o endpoint do Key Vault aceita a porta 443 só da aplicação;
    - o resto da VNet é negado.
- **PostgreSQL 16 Flexible Server:** só na rede privada, TLS 1.2+, sem login Entra.
- **Key Vault:** RBAC, purge protection, sem acesso público e com endpoint privado.
- **Identidade gerenciada:** leitura de segredos e `AcrPull` (se houver ACR).
- **Log Analytics:** diagnóstico do Key Vault, do PostgreSQL e da aplicação.

## 1. Pré-requisitos

- **Azure Cloud Shell (bash)** ou outro terminal com Azure CLI e Bicep. Você precisa de Contributor no resource group e de User Access Administrator (ou Owner), porque o deploy cria atribuições de RBAC.
- **App registration de login do painel**, single-tenant, no seu tenant. O redirect URI é a saída `redirectUriEntra`, mostrada no fim do deploy.
- **As duas imagens publicadas**, de preferência num ACR do mesmo resource group. A identidade gerenciada lê o ACR, sem senha.

```bash
docker build -t <acr>.azurecr.io/governorweb:0.0.1 .
docker build --target migracao -t <acr>.azurecr.io/governorweb-migracao:0.0.1 .
az acr login -n <acr>
docker push <acr>.azurecr.io/governorweb:0.0.1
docker push <acr>.azurecr.io/governorweb-migracao:0.0.1
```

No deploy, use as imagens por digest (`...@sha256:...`). Uma tag pode ser reescrita.

## 2. Segredos

Os segredos entram como parâmetros `@secure()`, lidos de variáveis de ambiente pelos arquivos `*.bicepparam`. O Resource Manager não grava parâmetros seguros no histórico do deploy. O módulo `modulos/segredos.bicep` grava no Key Vault:

| Segredo no Key Vault | Variável na aplicação | Origem |
| --- | --- | --- |
| `database-url` | `DATABASE_URL` da web | Montada com `GW_PG_APP_SENHA` (role `governorweb_app`) e `sslmode=require` (o driver `pg` verifica o certificado nesse modo) |
| `database-url-coletor` | `DATABASE_URL` do coletor | Montada com `GW_PG_COLETOR_SENHA` (role `governorweb_coletor`, issue #52). Só com coletor |
| `nextauth-secret` | `NEXTAUTH_SECRET` | `openssl rand -base64 48` |
| `totp-encryption-key` | `TOTP_ENCRYPTION_KEY` | `openssl rand -hex 32` |
| `entra-client-id` / `entra-tenant-id` / `entra-client-secret` | `ENTRA_*` | App registration de login |

**Quem lê o quê.** Web e coletor têm identidades gerenciadas separadas (`<prefixo>-id` e `<prefixo>-coletor-id`), e a role *Key Vault Secrets User* é atribuída no escopo de **cada segredo**, nunca no cofre inteiro:

| Segredo | Web | Coletor |
| --- | :---: | :---: |
| `database-url` | ✓ | — |
| `database-url-coletor` | — | ✓ |
| `nextauth-secret`, `totp-encryption-key`, `entra-*` | ✓ | — |
| `gw-ms-client-id`, `gw-ms-cert-pem`, `gw-ms-key-pem` | — | ✓ |
| `gw-google-sa-email` e, só sem federação, `gw-google-sa-key-pem` | — | ✓ |
| `gw-alerta-webhook-url` e, com assinatura, `gw-alerta-webhook-segredo` (opcionais) | — | ✓ |
| `gw-alerta-email-senha`, `gw-alerta-jira-token`, `gw-alerta-servicenow-senha` (opcionais, só com o canal ligado) | — | ✓ |

A web recebe só o client ID do app de coleta, como variável comum (`GW_MS_CLIENT_ID`), para montar o link de consentimento. O CI compila os templates e roda `scripts/verificar-infra.mjs`, que falha se algum papel de dados do Key Vault (ou Owner/User Access Administrator) ficar fora do escopo de um segredo, se a web alcançar um segredo `gw-*` ou um parâmetro seguro do coletor, se o coletor tiver ingress ou dividir identidade com a web, se a web alcançar a conexão do coletor ou o coletor a da web (regra 9), ou se o cofre sair do modo RBAC. Desde a v0.3.0-alpha.5 (regra 10), falha também se uma variável de senha, token, segredo ou a URL do webhook chegar ao coletor como valor no template, se um segredo de Container App (web ou coletor) tiver valor em vez de `keyVaultUrl`, ou se o nome de uma variável do coletor for montado por expressão que possa esconder uma credencial. O próprio verificador é testado no CI com mutações conhecidas (`scripts/verificar-infra-mutacoes.mjs`).

O script de implantação precisa do `jq` (já vem no Cloud Shell). Antes e depois de gravar os segredos, ele remove da web qualquer acesso ao cofre inteiro e, no fim, aborta se a web tiver papel de dados do Key Vault fora dos próprios segredos, inclusive herdado do resource group ou da assinatura (esses ele não apaga: mostra quais são para você remover). Ao desligar o coletor, os segredos `gw-*` e as atribuições do coletor continuam no cofre (o deploy incremental não apaga); a web nunca os lê, mas apague-os se o coletor não voltar.

`NEXTAUTH_URL` não é segredo. O template calcula o valor a partir do nome da aplicação.

As senhas das roles do banco nunca chegam ao servidor em texto. A migração calcula o verificador SCRAM-SHA-256 dentro do container e envia só o verificador. Senhas devem usar apenas caracteres ASCII imprimíveis.

> **Atenção:** guarde os valores num cofre seu (gerenciador de senhas) e reutilize em todo deploy.
> - Se `GW_TOTP_CHAVE` mudar, o MFA de todos os operadores deixa de valer.
> - Trocar `GW_PG_*` é seguro: a migração reaplica as senhas antes de a aplicação subir.

```bash
export GW_PREFIXO=gwlab
export GW_IMAGEM='<acr>.azurecr.io/governorweb@sha256:...'
export GW_IMAGEM_MIGRACAO='<acr>.azurecr.io/governorweb-migracao@sha256:...'
export GW_ACR=<acr>
export GW_IPS_PERMITIDOS='203.0.113.10/32'      # CIDR IPv4 que podem abrir o painel, separados por vírgula
export GW_PG_ADMIN_SENHA='...'  GW_PG_DONA_SENHA='...'  GW_PG_APP_SENHA='...'
export GW_PG_COLETOR_SENHA='...'                  # obrigatória com coletor; diferente da GW_PG_APP_SENHA
export GW_NEXTAUTH_SECRET='...' GW_TOTP_CHAVE='...'
export GW_ENTRA_CLIENT_ID='...' GW_ENTRA_TENANT_ID='...' GW_ENTRA_CLIENT_SECRET='...'

# Coletor (opcional; só Container Apps). Sem GW_IMAGEM_COLETOR, nada do coletor é implantado.
export GW_IMAGEM_COLETOR='<acr>.azurecr.io/governorweb-coletor@sha256:...'
export GW_MS_CLIENT_ID='...'                      # app multi-tenant de coleta (ver docs/onboarding.md)
export GW_MS_CERT_PEM="$(cat gw-ms.crt)" GW_MS_KEY_PEM="$(cat gw-ms.key)"
export GW_GOOGLE_SA_EMAIL='...'                   # opcional: conector Google
# Google sem chave (recomendado; ver docs/onboarding.md, seção 2.4). Com isso, nada de chave do Google no Key Vault.
export GW_GOOGLE_WIF_AUDIENCE='//iam.googleapis.com/projects/<NÚMERO>/locations/global/workloadIdentityPools/<POOL>/providers/<PROVEDOR>'
export GW_GOOGLE_WIF_RECURSO_ENTRA='api://governorweb-google'
# export GW_GOOGLE_SA_KEY_PEM='...'               # só sem federação
```

Para não deixar senhas no histórico do shell, carregue as variáveis de um arquivo fora do repositório (`set -a; . ~/gw-lab.env; set +a`). O `.gitignore` e o `.dockerignore` já ignoram `*.env`.

## 3. Deploy

```bash
infra/azure/implantar.sh containerapps <resource-group>
# ou
infra/azure/implantar.sh webapp <resource-group>
```

O script valida as variáveis e recusa faixa `/0`, CIDR inválido e chaves fora do formato. O template também falha se alguma faixa liberar a internet inteira. Depois disso, roda três etapas:

1. **Base e segredos:** rede, NAT, NSGs, Key Vault, PostgreSQL, identidades, segredos e o acesso por segredo. A aplicação em execução não é alterada. Em ambientes criados antes da v0.2.0-alpha.2, o script também remove a leitura do cofre inteiro que a identidade da web tinha (o deploy incremental não apaga atribuições antigas).
2. **Migração:** um Container Instance na sub-rede `migracao` roda `infra/db/migrar.sh` (funções compartilhadas em `infra/azure/comum.sh`):
   - cria as roles se faltarem e reaplica as senhas, com o administrador do servidor;
   - aplica as migrações com a role dona, com TLS verificado (`verify-full` no psql, `sslaccept=strict` no Prisma).

   O script espera o container terminar e exige código de saída 0. Depois mostra o log e **apaga o container**, que guarda as senhas como `secureValue`. Se a migração falhar, a aplicação não é atualizada e o container fica para análise.
3. **Aplicação:** sobe a imagem nova da web, com uma réplica (exceção E4), e, se `GW_IMAGEM_COLETOR` estiver definida, o coletor: Container App sem ingress, uma réplica, saída pelo NAT Gateway.

O ARM considera um Container Instance pronto assim que ele inicia, sem esperar o fim. Por isso quem espera o término é o script, e não um `dependsOn`.

As etapas 1 e 3 tentam de novo uma vez, depois de 2 minutos. No primeiro deploy, as atribuições de RBAC recém-criadas (AcrPull, leitura do Key Vault) podem demorar para valer.

Depois do primeiro deploy:

1. Cadastre a saída `redirectUriEntra` no app registration.
2. Entre no painel com sua conta e configure o TOTP.
3. Crie a organização e torne-se ADMIN com o bootstrap. Ele roda dentro da rede privada, num Container Instance com a imagem de migração e só a credencial da role dona. O script espera o fim, mostra o resultado e apaga o container. O privilégio é dado pelo id estável do operador, nunca pelo e-mail:

```bash
infra/azure/bootstrap.sh <resource-group> --listar
infra/azure/bootstrap.sh <resource-group> --organizacao "Minha organização" --operador <uuid>
```

## 4. Nova versão

Publique as imagens (`docker build .`, `--target migracao` e `--target coletor`), atualize `GW_IMAGEM`, `GW_IMAGEM_MIGRACAO` e `GW_IMAGEM_COLETOR` e rode o script de novo. Cada execução de migração recebe um nome novo (data e hora).

Durante a etapa 2, a versão anterior continua no ar sobre o esquema novo. Por isso as migrações precisam ser compatíveis com a versão anterior: primeiro acrescentar, depois remover em outra versão (expand/contract).

Para um deploy sem migração, deixe `GW_IMAGEM_MIGRACAO` vazio.

### Atualizando da v0.2.0-alpha.8 ou anterior (role própria do coletor)

A v0.2.0-alpha.9 separa a role do banco do coletor (`governorweb_coletor`) da role da web. Defina `GW_PG_COLETOR_SENHA` (diferente da `GW_PG_APP_SENHA`) e rode o script como sempre. O que acontece:

1. **Base e segredos:** grava `database-url-coletor` e dá ao coletor a leitura dela.
2. **Migração:** `00-roles.sql` cria a role do coletor com a senha nova, e a migração tira da web a escrita dos dados coletados e as funções do coletor. Se a role não existir, a migração falha de propósito, antes de mudar qualquer coisa.
3. **Aplicação:** o coletor sobe com a conexão nova. Se ele subir com a role da web (por exemplo, com a variável antiga no `.env.coletor` local), recusa partir e diz o motivo no log. Só então o script remove a leitura antiga que o coletor tinha da `database-url` da web e confere que o coletor não tem acesso a nenhum segredo fora dos dele.

Sem `GW_PG_COLETOR_SENHA`, a migração não mexe na role do coletor (um deploy da variante Web App não derruba um coletor que já existe). Para desligar o login do coletor de propósito, rode o `00-roles.sql` com `-v coletor_password=` (vazio). Não pule a migração (`GW_IMAGEM_MIGRACAO` vazio) ao trocar para a imagem do coletor da alpha.9: sem a role, o coletor fica reiniciando.

Entre as etapas 2 e 3, o coletor antigo ainda usa a role da web e as coletas falham por falta de permissão até a revisão nova subir (alguns minutos). Coleta que falhar nessa janela pode ser pedida de novo pelo painel.

## 5. Saída de rede e coletores

O NAT Gateway dá um IP de saída fixo (saída `ipSaida`) à aplicação, nos dois caminhos, ao coletor e à migração. O coletor só existe na variante Container Apps; no caminho Web App, rode o coletor fora (ex.: `docker compose --profile coletor`). Ele serve para liberar o GovernorWeb em listas de IP de quem for monitorado.

O NAT não controla destino. A barreira de destino continua sendo a allowlist do cliente HTTP somente leitura (exceção E3 em `docs/security-exceptions.md`). Nenhum coletor vai para produção sem egress controlado.

### Conferir o isolamento depois do deploy (critério da issue #22)

```bash
cofre=$(az keyvault list -g <rg> --query "[0].id" -o tsv)
web=$(az identity show -g <rg> -n "$GW_PREFIXO-id" --query principalId -o tsv)
coletor=$(az identity show -g <rg> -n "$GW_PREFIXO-coletor-id" --query principalId -o tsv)
# Escopos onde cada identidade pode ler: a web não pode aparecer em nenhum gw-* nem no cofre inteiro.
az role assignment list --all --assignee "$web" --query "[?roleDefinitionName=='Key Vault Secrets User'].scope" -o tsv
az role assignment list --all --assignee "$coletor" --query "[?roleDefinitionName=='Key Vault Secrets User'].scope" -o tsv
```

O cofre é privado, então o teste de leitura negada (a web tentando ler `gw-ms-key-pem`) só dá para fazer de dentro da rede: no console do container da web, `curl` no endpoint de token da identidade gerenciada e depois no Key Vault deve voltar **403 Forbidden**.

## 6. Âncora externa da trilha de auditoria

Com o coletor, o deploy cria uma conta de armazenamento só para a âncora da cadeia de auditoria (exceção E1, mitigada): sem chave compartilhada, sem acesso público, com endpoint privado, imutabilidade por versão no container `ancora-auditoria` (parâmetro `retencaoAncoraDias`, padrão 365 dias, mínimo 30), versionamento, diagnóstico de leitura, escrita e exclusão para o Log Analytics, trava contra exclusão e cinco alertas no Azure Monitor:

- **batimento parado:** nenhuma linha `gw-ancora-v1` do coletor em 3 horas (coletor parado). O coletor escreve um batimento geral a cada rodada, mesmo sem nenhum registro;
- **organização sem batimento:** uma organização que teve âncora nas últimas 24 horas some do log por mais de 3 horas (ancoragem dela suprimida);
- **divergência ou falha:** o coletor achou a cadeia diferente das âncoras externas, não conseguiu gravar, viu anomalia no Blob ou não iniciou;
- **operação inesperada no armazenamento:** exclusão, cópia ou gravação por outra identidade que não a do coletor (StorageBlobLogs);
- **plano de controle:** política de imutabilidade alterada ou apagada, trava removida, configuração da conta alterada ou apagada, ou atribuição de papel no resource group (Activity Log).

Para receber os alertas por e-mail, defina `GW_EMAIL_ALERTAS` antes do deploy. Sem ele, os alertas aparecem só no portal (Monitor → Alertas).

A cada hora, o coletor lê os registros novos de cada organização até o fim, recalcula a cadeia desde a última âncora (sem usar função do banco para saber onde ela termina) e escreve a cabeça no log (sequência e hash, nunca o conteúdo). Quando a cabeça muda, grava `<organização>/<sequência>-<hash>.json` no Blob. Na partida, lê todas as âncoras do Blob e confere cada uma contra a cadeia antes de seguir. A tela **Configurações** mostra a última âncora e avisa quando há registros sem âncora há mais de 3 horas ou quando a trilha não bate com ela.

**Testemunha na web (v0.2.0-alpha.9).** O mesmo cartão traz uma conferência que não passa pelo coletor: a identidade da web tem *Storage Blob Data Reader* só no container `ancora-auditoria`, lista as âncoras da organização (todas as versões) e recalcula a cadeia em Node a partir dos registros brutos. Ela liga junto com `GW_ANCORA_BLOB_ATIVA` (antes disso o container está vazio e a tela mostra "sem armazenamento externo"). O resultado fica em cache por 10 minutos por organização (1 minuto quando a leitura falha), com uma conferência por organização de cada vez, prazo total de 8 segundos, teto de 50 mil blobs (acima disso, "não confere: volume anormal") e de 500 mil registros (acima disso, a conferência fica para `npm run auditoria:verificar`). O cartão é renderizado à parte e não segura o resto da tela. "Não confere" lista o motivo (âncora com outro hash, sequência que sumiu, registro alterado, sobrescrita ou exclusão no Blob, registros sem âncora há mais de 3 horas); "não foi possível conferir" é falha de leitura, não prova de adulteração. A web recebe só a URL do container e o client ID da própria identidade (`GW_ANCORA_BLOB_URL`, `GW_AZURE_CLIENT_ID`); a configuração de gravação continua só no coletor, e o CI recusa o template que dê à web gravação no Blob ou a identidade do coletor (regra 8).

**Ordem do primeiro deploy.** Cada versão de blob herda a política de imutabilidade vigente quando é criada, e a política nasce desbloqueada. Por isso o coletor só grava no Blob depois do bloqueio:

1. Deploy normal: o Blob fica criado, mas o coletor grava só no log (`GW_ANCORA_BLOB_ATIVA` vazio ou `false`).
2. Bloqueie a política (irreversível: ninguém mais encurta a retenção da política nem apaga a conta enquanto houver âncora dentro dela):

   ```bash
   conta=$(az deployment group show -g <rg> -n <deploy> --query properties.outputs.contaAncora.value -o tsv)
   etag=$(az storage container immutability-policy show --account-name "$conta" -c ancora-auditoria --query etag -o tsv)
   az storage container immutability-policy lock --account-name "$conta" -c ancora-auditoria --if-match "$etag"
   ```

3. `export GW_ANCORA_BLOB_ATIVA=true GW_ANCORA_POLITICA_BLOQUEADA=true` e rode o deploy de novo. A segunda variável impede o deploy de reenviar a política (a API só cria ou altera política desbloqueada); mantenha as duas em todos os deploys seguintes.

**Verificar a trilha** de dentro da rede, no próprio coletor, que alcança o banco e o endpoint privado do Blob:

```bash
az containerapp exec -g <rg> -n "$GW_PREFIXO-coletor" \
  --command "node_modules/.bin/tsx --conditions=react-server src/coletor/verificar-auditoria.ts --blob"
```

A verificação recalcula a cadeia inteira em Node, sem chamar função do banco, lista todas as âncoras e versões do Blob (sequência e hash estão no nome) e imprime `OK` por organização ou `FALHA` com o motivo: cadeia quebrada (registro alterado, apagado ou fora de ordem), sequência ancorada com outro hash (log reescrito, inclusive com os hashes recalculados, ou âncora plantada), duas âncoras diferentes para a mesma sequência, sequência ancorada que sumiu (corte do fim), âncora sobrescrita ou apagada no Blob, organização com registros e sem âncora, ou registros sem âncora há mais de 3 horas (`--atraso-max-horas` muda o limite). Saída 0 = íntegro, 1 = falha de integridade, 2 = uso, 3 = erro de execução (não conclui nada). Se o `az containerapp exec` da sua versão do CLI não aceitar argumentos no `--command`, abra o shell (`--command sh`) e rode o comando lá dentro.

A segunda cópia, no Log Analytics (retenção de 90 dias do workspace), serve quando o Blob não estiver à mão. Exporte as linhas e verifique com `--ancoras` numa máquina que alcance o banco (o PostgreSQL é privado):

```bash
az monitor log-analytics query -w <workspace-id> -o json --timespan P90D \
  --analytics-query "ContainerAppConsoleLogs | where ContainerAppName == '$GW_PREFIXO-coletor' and Log contains 'gw-ancora-v1' | project Log" > ancoras.json
npm run auditoria:verificar -- --ancoras ancoras.json
```

Remover o resource group exige tirar a trava `*-nao-apagar` da conta da âncora. Com a política bloqueada, a conta só sai depois que todas as âncoras passarem da retenção.

## 7. Alertas e integrações de saída

Opcionais e combináveis. Formato, campos e comportamento de cada canal: [alertas.md](alertas.md).

### Webhook

Defina antes do script, como as demais variáveis:

```bash
export GW_ALERTA_WEBHOOK_URL="https://receptor.exemplo.com/governorweb"   # só https://
export GW_ALERTA_WEBHOOK_SEGREDO="$(openssl rand -hex 32)"                # guarde para o receptor
export GW_ALERTA_SEVERIDADE_MINIMA="ALTA"                                 # BAIXA, MEDIA, ALTA ou CRITICA
```

A URL e o segredo vão para o Key Vault (`gw-alerta-webhook-url` e `gw-alerta-webhook-segredo`) e só o coletor os lê. O template falha se a URL não começar com `https://`, e o verificador de infra recusa o template que entregue esses segredos à web. `GW_URL_PUBLICA` é preenchida com o FQDN da web, para o link do alerta. Sem `GW_ALERTA_WEBHOOK_URL`, os alertas ficam desligados. Para desligar depois, rode o script sem a variável; o segredo antigo continua no cofre (o deploy incremental não apaga), então apague-o.

### E-mail, syslog, Jira e ServiceNow

```bash
# E-mail (TLS obrigatório)
export GW_ALERTA_EMAIL_SMTP_HOST="smtp.office365.com" GW_ALERTA_EMAIL_SMTP_USUARIO="governorweb@empresa.com"
export GW_ALERTA_EMAIL_SMTP_SENHA="..." GW_ALERTA_EMAIL_DE="governorweb@empresa.com" GW_ALERTA_EMAIL_PARA="soc@empresa.com"
# Syslog em CEF sobre TLS (CA opcional, em PEM)
export GW_ALERTA_SYSLOG_HOST="siem.empresa.com" GW_ALERTA_SYSLOG_CA_PEM="$(cat ca-do-siem.pem)"
# Jira Cloud
export GW_ALERTA_JIRA_URL="https://empresa.atlassian.net" GW_ALERTA_JIRA_EMAIL="bot@empresa.com"
export GW_ALERTA_JIRA_TOKEN="..." GW_ALERTA_JIRA_PROJETO="SEG"
# ServiceNow
export GW_ALERTA_SERVICENOW_URL="https://empresa.service-now.com" GW_ALERTA_SERVICENOW_USUARIO="gw.integracao"
export GW_ALERTA_SERVICENOW_SENHA="..." GW_ALERTA_SERVICENOW_GRUPO="Segurança da Informação"
```

Senha SMTP, token do Jira e senha do ServiceNow vão para o Key Vault (`gw-alerta-email-senha`, `gw-alerta-jira-token`, `gw-alerta-servicenow-senha`), só com o canal ligado, e só o coletor os lê. Endereços, usuários e o projeto vão como variáveis comuns do coletor. Severidade própria por canal: parâmetro `alertaSeveridadePorCanal` no `.bicepparam` (ex.: `{ JIRA: 'CRITICA', SENTINEL: 'MEDIA' }`).

### Microsoft Sentinel

```bash
export GW_ALERTA_SENTINEL=1
# Opcional: o workspace do Sentinel, se não for o da plataforma (mesma assinatura)
export GW_ALERTA_SENTINEL_WORKSPACE="sentinel-soc" GW_ALERTA_SENTINEL_WORKSPACE_RG="rg-soc"
```

O deploy cria, no resource group do workspace, a tabela `GovernorWebAlertas_CL` (retenção de 90 dias), um endpoint de coleta (DCE) e uma regra de coleta (DCR), e dá à identidade do coletor só *Monitoring Metrics Publisher* nessa DCR. O endpoint e o id da DCR vão para o coletor como variáveis comuns. Nenhuma chave de workspace nem segredo. Quem implanta precisa poder criar esses recursos e atribuir o papel no resource group do workspace.

Sem egress controlado (exceção E3), o coletor alcança os hosts de saída como qualquer outro; ao fechar a saída, inclua os hosts dos canais ligados (o do webhook, o SMTP, `*.ingest.monitor.azure.com`, o receptor syslog, o Jira e o ServiceNow).

## 8. Remover e recriar

O Key Vault tem purge protection e nome fixo, derivado do prefixo e do resource group. Se você apagar o resource group e recriar com o mesmo prefixo em até 90 dias, o nome colide com o cofre em soft delete, que não pode ser expurgado. Há duas saídas:

- recuperar o cofre antes do deploy: `az keyvault recover --name <nome>`;
- usar outro `GW_PREFIXO`.

## Referências

- Container Apps em VNet própria (delegação só com workload profiles; NAT/UDR só com workload profiles): https://learn.microsoft.com/azure/container-apps/vnet-custom e https://learn.microsoft.com/azure/container-apps/networking
- Container Apps, segredos com Key Vault: https://learn.microsoft.com/azure/container-apps/manage-secrets
- Container Apps, logs pelo Azure Monitor: https://learn.microsoft.com/azure/container-apps/log-options
- App Service, referências ao Key Vault: https://learn.microsoft.com/azure/app-service/app-service-key-vault-references
- App Service, VNet Integration e route all: https://learn.microsoft.com/azure/app-service/overview-vnet-integration
- App Service, access restrictions: https://learn.microsoft.com/azure/app-service/app-service-ip-restrictions
- Saída padrão desativada em novas VNets: https://learn.microsoft.com/azure/virtual-network/ip-services/default-outbound-access
- Container Instances em VNet: https://learn.microsoft.com/azure/container-instances/container-instances-vnet
- PostgreSQL Flexible Server, rede privada: https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-networking-private
- Prisma, TLS no motor de migração (`sslaccept=strict`): https://www.prisma.io/docs/orm/overview/databases/postgresql
- Key Vault, soft delete e purge protection: https://learn.microsoft.com/azure/key-vault/general/soft-delete-overview
- Blob, imutabilidade por versão e políticas de retenção (WORM): https://learn.microsoft.com/azure/storage/blobs/immutable-version-level-worm-policies e https://learn.microsoft.com/azure/storage/blobs/immutable-policy-configure-version-scope
- Blob sem chave compartilhada (só Entra ID): https://learn.microsoft.com/azure/storage/common/shared-key-authorization-prevent
- Container Apps, tabela `ContainerAppConsoleLogs` no Log Analytics: https://learn.microsoft.com/azure/azure-monitor/reference/tables/containerappconsolelogs
