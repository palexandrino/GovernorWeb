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
| `database-url` | `DATABASE_URL` | Montada com `GW_PG_APP_SENHA` e `sslmode=require` (o driver `pg` verifica o certificado nesse modo) |
| `nextauth-secret` | `NEXTAUTH_SECRET` | `openssl rand -base64 48` |
| `totp-encryption-key` | `TOTP_ENCRYPTION_KEY` | `openssl rand -hex 32` |
| `entra-client-id` / `entra-tenant-id` / `entra-client-secret` | `ENTRA_*` | App registration de login |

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
export GW_NEXTAUTH_SECRET='...' GW_TOTP_CHAVE='...'
export GW_ENTRA_CLIENT_ID='...' GW_ENTRA_TENANT_ID='...' GW_ENTRA_CLIENT_SECRET='...'
```

Para não deixar senhas no histórico do shell, carregue as variáveis de um arquivo fora do repositório (`set -a; . ~/gw-lab.env; set +a`). O `.gitignore` e o `.dockerignore` já ignoram `*.env`.

## 3. Deploy

```bash
infra/azure/implantar.sh containerapps <resource-group>
# ou
infra/azure/implantar.sh webapp <resource-group>
```

O script valida as variáveis e recusa faixa `/0`, CIDR inválido e chaves fora do formato. O template também falha se alguma faixa liberar a internet inteira. Depois disso, roda três etapas:

1. **Base e segredos:** rede, NAT, NSGs, Key Vault, PostgreSQL, identidade e segredos. A aplicação em execução não é alterada.
2. **Migração:** um Container Instance na sub-rede `migracao` roda `infra/db/migrar.sh` (funções compartilhadas em `infra/azure/comum.sh`):
   - cria as roles se faltarem e reaplica as senhas, com o administrador do servidor;
   - aplica as migrações com a role dona, com TLS verificado (`verify-full` no psql, `sslaccept=strict` no Prisma).

   O script espera o container terminar e exige código de saída 0. Depois mostra o log e **apaga o container**, que guarda as senhas como `secureValue`. Se a migração falhar, a aplicação não é atualizada e o container fica para análise.
3. **Aplicação:** sobe a imagem nova, com uma réplica (exceção E4).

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

Publique as duas imagens, atualize `GW_IMAGEM` e `GW_IMAGEM_MIGRACAO` e rode o script de novo. Cada execução de migração recebe um nome novo (data e hora).

Durante a etapa 2, a versão anterior continua no ar sobre o esquema novo. Por isso as migrações precisam ser compatíveis com a versão anterior: primeiro acrescentar, depois remover em outra versão (expand/contract).

Para um deploy sem migração, deixe `GW_IMAGEM_MIGRACAO` vazio.

## 5. Saída de rede e coletores

O NAT Gateway dá um IP de saída fixo (saída `ipSaida`) à aplicação, nos dois caminhos, e à migração. Ele serve para liberar o GovernorWeb em listas de IP de quem for monitorado.

O NAT não controla destino. A barreira de destino continua sendo a allowlist do cliente HTTP somente leitura (exceção E3 em `docs/security-exceptions.md`). Nenhum coletor vai para produção sem egress controlado.

## 6. Remover e recriar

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
