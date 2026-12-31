#!/usr/bin/env bash
# GovernorWeb — implantação em três etapas no Azure
#
#   1. base e segredos (rede, NAT, Key Vault, PostgreSQL, identidade), sem trocar a aplicação;
#   2. migração num Container Instance privado: espera o fim, exige código de saída 0,
#      mostra o log e apaga o container (que guarda as senhas);
#   3. aplicação com a imagem nova.
#
# Uso: infra/azure/implantar.sh <containerapps|webapp> <resource-group>
# Variáveis: veja docs/implantacao-azure.md (GW_*). GW_IMAGEM_MIGRACAO vazio pula a etapa 2.
# Recomendado: Azure Cloud Shell (bash, az e bicep já instalados).
set -euo pipefail

alvo="${1:-}"
grupo="${2:-}"
if [[ "$alvo" != "containerapps" && "$alvo" != "webapp" ]] || [[ -z "$grupo" ]]; then
  echo "Uso: $0 <containerapps|webapp> <resource-group>" >&2
  exit 2
fi

pasta="$(cd "$(dirname "$0")" && pwd)"

# ─── Checagens antes de criar qualquer coisa ─────────────────────────────────
for v in GW_IMAGEM GW_IPS_PERMITIDOS GW_PG_ADMIN_SENHA GW_PG_APP_SENHA GW_NEXTAUTH_SECRET \
         GW_TOTP_CHAVE GW_ENTRA_CLIENT_ID GW_ENTRA_TENANT_ID GW_ENTRA_CLIENT_SECRET; do
  if [[ -z "${!v:-}" ]]; then echo "Variável $v ausente." >&2; exit 1; fi
done
# Coletor com role própria no banco (issue #52): senha obrigatória e diferente da senha da web.
if [[ "$alvo" == "containerapps" && -n "${GW_IMAGEM_COLETOR:-}" ]]; then
  if [[ -z "${GW_PG_COLETOR_SENHA:-}" ]]; then
    echo "Variável GW_PG_COLETOR_SENHA ausente (o coletor tem role própria no banco)." >&2; exit 1
  fi
  if [[ "$GW_PG_COLETOR_SENHA" == "$GW_PG_APP_SENHA" ]]; then
    echo "GW_PG_COLETOR_SENHA precisa ser diferente de GW_PG_APP_SENHA." >&2; exit 1
  fi
fi
if [[ -n "${GW_IMAGEM_MIGRACAO:-}" && -z "${GW_PG_DONA_SENHA:-}" ]]; then
  echo "Variável GW_PG_DONA_SENHA ausente (necessária para a migração)." >&2; exit 1
fi
IFS=',' read -ra faixas <<< "$GW_IPS_PERMITIDOS"
for faixa in "${faixas[@]}"; do
  faixa="$(echo "$faixa" | tr -d '[:space:]')"
  if [[ ! "$faixa" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/([0-9]|[12][0-9]|3[0-2])$ ]]; then
    echo "Faixa inválida em GW_IPS_PERMITIDOS: '$faixa' (use CIDR IPv4, ex.: 203.0.113.10/32)." >&2; exit 1
  fi
  if [[ "$faixa" == */0 ]]; then
    echo "GW_IPS_PERMITIDOS não pode liberar a internet inteira ($faixa)." >&2; exit 1
  fi
done
if [[ ! "$GW_TOTP_CHAVE" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "GW_TOTP_CHAVE precisa ter 64 caracteres hexadecimais (openssl rand -hex 32)." >&2; exit 1
fi
if (( ${#GW_NEXTAUTH_SECRET} < 32 )); then
  echo "GW_NEXTAUTH_SECRET precisa ter pelo menos 32 caracteres." >&2; exit 1
fi

# shellcheck source=infra/azure/comum.sh
source "$pasta/comum.sh"

implantar_principal() {
  GW_IMPLANTAR_APLICACAO="$1" az deployment group create -g "$grupo" \
    -n "governorweb-$alvo-$2" \
    -f "$pasta/$alvo.bicep" -p "$pasta/$alvo.bicepparam" \
    --query properties.outputs -o json
}

# ─── 1. Base e segredos ──────────────────────────────────────────────────────
echo "== 1/3 Base e segredos"
# ─── Acesso ao Key Vault: só por segredo (ameaça T30) ─────────────────────────
# Até a v0.2.0-alpha.1 a identidade da web lia o cofre inteiro. O deploy incremental não apaga
# atribuições antigas, então o script remove a do cofre inteiro ANTES da etapa 1 (que grava os
# segredos do coletor) e confere de novo no fim. As revisões em execução mantêm os segredos já lidos.
PAPEIS_DADOS_COFRE="Key Vault Secrets User|Key Vault Secrets Officer|Key Vault Administrator|Key Vault Data Access Administrator|Key Vault Reader"
cofre_id() { az keyvault list -g "$grupo" --query "[?starts_with(name, '${GW_PREFIXO:-gwlab}kv')].id | [0]" -o tsv; }
principal_web() { az identity show -g "$grupo" -n "${GW_PREFIXO:-gwlab}-id" --query principalId -o tsv 2>/dev/null || true; }
principal_coletor() { az identity show -g "$grupo" -n "${GW_PREFIXO:-gwlab}-coletor-id" --query principalId -o tsv 2>/dev/null || true; }

# Remove papel de dados da web no escopo do cofre inteiro. Atribuições herdadas (resource group,
# assinatura) não são apagadas pelo script: conferir_acesso_web aborta o deploy e mostra quais são.
remover_acesso_cofre_inteiro() {
  local cofre principal id
  cofre="$(cofre_id)"; principal="$(principal_web)"
  [[ -n "$cofre" && -n "$principal" ]] || return 0
  while read -r id; do
    [[ -n "$id" ]] || continue
    echo "   removendo acesso da web ao cofre inteiro: $id"
    az role assignment delete --ids "$id" > /dev/null
  done < <(az role assignment list --all --assignee "$principal" -o json \
    | jq -r --arg cofre "${cofre,,}" --arg papeis "$PAPEIS_DADOS_COFRE" \
      '.[] | select((.roleDefinitionName | test("^(" + $papeis + ")$")) and ((.scope | ascii_downcase) | contains("/secrets/") | not) and ((.scope | ascii_downcase) == $cofre)) | .id')
}

# A web só pode ter papel de dados do cofre em segredos dela; senão o deploy é abortado.
conferir_acesso_web() {
  local principal indevidos
  principal="$(principal_web)"
  [[ -n "$principal" ]] || return 0
  indevidos="$(az role assignment list --all --assignee "$principal" -o json \
    | jq -r --arg papeis "$PAPEIS_DADOS_COFRE" \
      '.[] | select(.roleDefinitionName | test("^(" + $papeis + ")$")) | .scope | select((ascii_downcase | test("/secrets/(database-url|nextauth-secret|totp-encryption-key|entra-client-id|entra-tenant-id|entra-client-secret)$")) | not)')"
  if [[ -n "$indevidos" ]]; then
    echo "ERRO: a identidade da web tem acesso a dados do Key Vault fora dos próprios segredos:" >&2
    echo "$indevidos" >&2
    exit 1
  fi
}

# Até a v0.2.0-alpha.8 o coletor lia a database-url da web. O deploy incremental não apaga a
# atribuição antiga: ela sai no fim, depois que a revisão nova do coletor (com a database-url-coletor)
# subiu. Se a migração falhar, o coletor antigo continua com a conexão dele (issue #52).
remover_acesso_coletor_banco_web() {
  local principal id
  principal="$(principal_coletor)"
  [[ -n "$principal" ]] || return 0
  while read -r id; do
    [[ -n "$id" ]] || continue
    echo "   removendo acesso do coletor à database-url da web: $id"
    az role assignment delete --ids "$id" > /dev/null
  done < <(az role assignment list --all --assignee "$principal" -o json \
    | jq -r --arg papeis "$PAPEIS_DADOS_COFRE" \
      '.[] | select((.roleDefinitionName | test("^(" + $papeis + ")$")) and ((.scope | ascii_downcase) | test("/secrets/database-url$"))) | .id')
}

# O coletor só pode ter papel de dados do cofre nos segredos dele; senão o deploy é abortado.
conferir_acesso_coletor() {
  local principal indevidos
  principal="$(principal_coletor)"
  [[ -n "$principal" ]] || return 0
  indevidos="$(az role assignment list --all --assignee "$principal" -o json \
    | jq -r --arg papeis "$PAPEIS_DADOS_COFRE" \
      '.[] | select(.roleDefinitionName | test("^(" + $papeis + ")$")) | .scope | select((ascii_downcase | test("/secrets/(database-url-coletor|gw-[a-z0-9-]+)$")) | not)')"
  if [[ -n "$indevidos" ]]; then
    echo "ERRO: a identidade do coletor tem acesso a dados do Key Vault fora dos próprios segredos:" >&2
    echo "$indevidos" >&2
    exit 1
  fi
}

command -v jq > /dev/null || { echo "jq é necessário para conferir o acesso ao Key Vault." >&2; exit 1; }

# Migração de chave para federação do Google: o deploy incremental não apaga o segredo antigo.
avisar_chave_google_antiga() {
  local cofre
  [[ -n "${GW_GOOGLE_WIF_AUDIENCE:-}" ]] || return 0
  cofre="$(cofre_id)"
  [[ -n "$cofre" ]] || return 0
  if az keyvault secret list --id "https://$(basename "$cofre").vault.azure.net" --query "[?name=='gw-google-sa-key-pem'] | [0].id" -o tsv 2>/dev/null | grep -q .; then
    echo "AVISO: a federação do Google está configurada, mas o segredo gw-google-sa-key-pem ainda existe no Key Vault." >&2
    echo "       Apague a chave no Google (IAM > Service account > Keys) e siga 'Migrando de chave' em docs/onboarding.md." >&2
  fi
}
remover_acesso_cofre_inteiro
com_nova_tentativa implantar_principal false base > /dev/null
remover_acesso_cofre_inteiro
conferir_acesso_web
avisar_chave_google_antiga

# ─── 2. Migração ─────────────────────────────────────────────────────────────
if [[ -n "${GW_IMAGEM_MIGRACAO:-}" ]]; then
  echo "== 2/3 Migração"
  GW_TAREFA=migracao
  GW_EXECUCAO_MIGRACAO="${GW_EXECUCAO_MIGRACAO:-$(date -u +%Y%m%d%H%M%S)}"
  export GW_TAREFA GW_EXECUCAO_MIGRACAO
  if ! executar_tarefa_banco "$grupo" "$pasta"; then
    echo "A aplicação NÃO foi atualizada." >&2
    exit 1
  fi
else
  echo "== 2/3 Migração pulada (GW_IMAGEM_MIGRACAO vazio)"
fi

# ─── 3. Aplicação ────────────────────────────────────────────────────────────
echo "== 3/3 Aplicação"
com_nova_tentativa implantar_principal true aplicacao
conferir_acesso_web
remover_acesso_coletor_banco_web
conferir_acesso_coletor
