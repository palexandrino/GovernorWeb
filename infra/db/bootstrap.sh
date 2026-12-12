#!/bin/sh
# GovernorWeb — bootstrap da primeira organização, dentro da rede privada
#
# Executado pela imagem "migracao" quando infra/azure/bootstrap.sh pede. Recebe os
# argumentos do scripts/bootstrap.ts (--listar, ou --organizacao "Nome" --operador <uuid>)
# como lista, sem shell no meio, e usa só a credencial da role dona.
#
# Variáveis esperadas (nunca são impressas): POSTGRES_HOST, OWNER_PASSWORD
set -eu

for v in POSTGRES_HOST OWNER_PASSWORD; do
  eval "valor=\${$v:-}"
  if [ -z "$valor" ]; then
    echo "Variável $v ausente." >&2
    exit 1
  fi
done

# O driver pg verifica certificado e nome do servidor com sslmode=verify-full.
# shellcheck disable=SC2016  # o template literal é JavaScript, não shell
DATABASE_URL_MIGRATE="$(node -e 'const e=encodeURIComponent; process.stdout.write(`postgresql://governorweb_owner:${e(process.env.OWNER_PASSWORD)}@${process.env.POSTGRES_HOST}:5432/governorweb?sslmode=verify-full`)')"
export DATABASE_URL_MIGRATE

exec node_modules/.bin/tsx scripts/bootstrap.ts "$@"
