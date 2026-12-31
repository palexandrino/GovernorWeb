#!/bin/sh
# GovernorWeb — migração do banco (imagem "migracao" do Dockerfile)
#
# Executado uma vez por versão, dentro da rede privada, por infra/azure/implantar.sh:
#   1. cria as roles se faltarem e reaplica as senhas (infra/db/00-roles.sql), com o
#      administrador do servidor;
#   2. aplica as migrações com a role dona (prisma migrate deploy).
#
# Variáveis esperadas (nunca são impressas):
#   POSTGRES_HOST, POSTGRES_ADMIN_USER, POSTGRES_ADMIN_PASSWORD, OWNER_PASSWORD, APP_PASSWORD
#   COLETOR_PASSWORD (opcional: vazia ou ausente = a role governorweb_coletor fica como está;
#   para desligar o login de propósito, rode 00-roles.sql com -v coletor_password= vazio)
set -eu

for v in POSTGRES_HOST POSTGRES_ADMIN_USER POSTGRES_ADMIN_PASSWORD OWNER_PASSWORD APP_PASSWORD; do
  eval "valor=\${$v:-}"
  if [ -z "$valor" ]; then
    echo "Variável $v ausente." >&2
    exit 1
  fi
done

# TLS com verificação do certificado e do nome do servidor (raízes públicas da imagem).
RAIZES=/etc/ssl/certs/ca-certificates.crt

# O servidor recebe só verificadores SCRAM, calculados aqui. Os valores passam por
# variáveis de ambiente, nunca pela linha de comando (visível em /proc).
GW_OWNER_SECRET="$(node infra/db/scram.mjs OWNER_PASSWORD)"
GW_APP_SECRET="$(node infra/db/scram.mjs APP_PASSWORD)"
export GW_OWNER_SECRET GW_APP_SECRET
if [ -n "${COLETOR_PASSWORD:-}" ]; then
  GW_COLETOR_SECRET="$(node infra/db/scram.mjs COLETOR_PASSWORD)"
  export GW_COLETOR_SECRET
fi

echo "1/2 Criando roles e aplicando senhas..."
PGPASSWORD="$POSTGRES_ADMIN_PASSWORD" PGSSLMODE=verify-full PGSSLROOTCERT="$RAIZES" psql \
  -h "$POSTGRES_HOST" -U "$POSTGRES_ADMIN_USER" -d governorweb \
  -v ON_ERROR_STOP=1 -q -f infra/db/00-roles.sql
unset GW_OWNER_SECRET GW_APP_SECRET GW_COLETOR_SECRET

# URL da role dona, com a senha codificada para URL. O motor de migração do Prisma
# só verifica o certificado com sslaccept=strict (sslmode=verify-full é ignorado por ele).
# shellcheck disable=SC2016  # o template literal é JavaScript, não shell
DATABASE_URL_MIGRATE="$(node -e 'const e=encodeURIComponent; process.stdout.write(`postgresql://governorweb_owner:${e(process.env.OWNER_PASSWORD)}@${process.env.POSTGRES_HOST}:5432/governorweb?sslmode=require&sslaccept=strict`)')"
export DATABASE_URL_MIGRATE

echo "2/2 Aplicando as migrações..."
node_modules/.bin/prisma migrate deploy
echo "Migração concluída."
