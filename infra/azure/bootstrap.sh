#!/usr/bin/env bash
# GovernorWeb — bootstrap no Azure, sem abrir o banco para fora da rede privada
#
# Roda scripts/bootstrap.ts num Container Instance na sub-rede "migracao", com a imagem
# de migração e só a credencial da role dona. Espera o fim, mostra o resultado e apaga o
# container.
#
# Uso:
#   infra/azure/bootstrap.sh <resource-group> --listar
#   infra/azure/bootstrap.sh <resource-group> --organizacao "Minha organização" --operador <uuid>
# Variáveis: GW_PREFIXO, GW_IMAGEM_MIGRACAO, GW_PG_DONA_SENHA e, se usar ACR, GW_ACR.
set -euo pipefail

grupo="${1:-}"
shift || true
uso() {
  echo "Uso: $0 <resource-group> --listar" >&2
  echo "     $0 <resource-group> --organizacao \"Nome\" --operador <uuid>" >&2
  exit 2
}
[[ -n "$grupo" && $# -ge 1 ]] || uso

# Aceita só as duas formas conhecidas (o bootstrap.ts valida de novo).
if [[ "$1" == "--listar" && $# -eq 1 ]]; then
  :
elif [[ $# -eq 4 && "$1" == "--organizacao" && "$3" == "--operador" ]]; then
  [[ "$4" =~ ^[0-9a-fA-F-]{36}$ ]] || { echo "O --operador precisa ser o UUID mostrado pelo --listar." >&2; exit 2; }
  (( ${#2} >= 1 && ${#2} <= 200 )) || { echo "O nome da organização precisa ter de 1 a 200 caracteres." >&2; exit 2; }
else
  uso
fi

for v in GW_IMAGEM_MIGRACAO GW_PG_DONA_SENHA; do
  if [[ -z "${!v:-}" ]]; then echo "Variável $v ausente." >&2; exit 1; fi
done
command -v jq > /dev/null || { echo "jq não encontrado (o Azure Cloud Shell já tem)." >&2; exit 1; }

pasta="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=infra/azure/comum.sh
source "$pasta/comum.sh"

# Argumentos viram uma lista JSON: nome com espaço ou aspas chega intacto e sem shell.
GW_BOOTSTRAP_ARGUMENTOS="$(jq -cn '$ARGS.positional' --args -- "$@")"
GW_TAREFA=bootstrap
GW_EXECUCAO_MIGRACAO="$(date -u +%Y%m%d%H%M%S)"
export GW_BOOTSTRAP_ARGUMENTOS GW_TAREFA GW_EXECUCAO_MIGRACAO

executar_tarefa_banco "$grupo" "$pasta"
