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
com_nova_tentativa implantar_principal false base > /dev/null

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
