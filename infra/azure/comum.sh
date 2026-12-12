#!/usr/bin/env bash
# GovernorWeb — funções compartilhadas por implantar.sh e bootstrap.sh (carregado com "source").

# Repete uma vez: no primeiro deploy, atribuições de RBAC recém-criadas (AcrPull,
# leitura do Key Vault) podem levar alguns minutos para valer.
com_nova_tentativa() {
  if ! "$@"; then
    echo "Falhou; aguardando 2 minutos (propagação de permissões) e tentando de novo..." >&2
    sleep 120
    "$@"
  fi
}

# Implanta migracao.bicep para uma tarefa de banco (migracao ou bootstrap), espera o
# container terminar, mostra o log, exige código de saída 0 e apaga o container, que
# guarda senhas como secureValue. Em caso de falha, o container fica para análise.
# Uso: executar_tarefa_banco <resource-group> <pasta-dos-templates>
# Variáveis: GW_TAREFA, GW_EXECUCAO_MIGRACAO e as do migracao.bicepparam.
executar_tarefa_banco() {
  local grupo="$1" pasta="$2" container estado="" codigo=""

  # shellcheck disable=SC2329  # chamada indiretamente por com_nova_tentativa
  implantar_tarefa() {
    az deployment group create -g "$grupo" -n "governorweb-$GW_TAREFA-$GW_EXECUCAO_MIGRACAO" \
      -f "$pasta/migracao.bicep" -p "$pasta/migracao.bicepparam" \
      --query properties.outputs.nomeContainer.value -o tsv
  }
  # Checagem explícita: dentro de "if !" o set -e não interrompe a função.
  container="$(com_nova_tentativa implantar_tarefa)" || return 1
  [[ -n "$container" ]] || { echo "O deploy não devolveu o nome do container." >&2; return 1; }

  for _ in $(seq 1 120); do   # até 20 minutos
    estado="$(az container show -g "$grupo" -n "$container" \
      --query "containers[0].instanceView.currentState.state" -o tsv 2>/dev/null || true)"
    [[ "$estado" == "Terminated" ]] && break
    sleep 10
  done
  codigo="$(az container show -g "$grupo" -n "$container" \
    --query "containers[0].instanceView.currentState.exitCode" -o tsv 2>/dev/null || true)"
  az container logs -g "$grupo" -n "$container" || true

  if [[ "$estado" != "Terminated" || "$codigo" != "0" ]]; then
    echo "A tarefa '$GW_TAREFA' não terminou com sucesso (estado: ${estado:-?}, código: ${codigo:-?})." >&2
    echo "Depois de analisar, apague o container: az container delete -g $grupo -n $container --yes" >&2
    return 1
  fi
  az container delete -g "$grupo" -n "$container" --yes -o none
  echo "Tarefa '$GW_TAREFA' concluída; container removido."
}
