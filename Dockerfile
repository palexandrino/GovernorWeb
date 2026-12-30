# syntax=docker/dockerfile:1.7
# GovernorWeb — imagens da aplicação e da migração
#
#   docker build -t governorweb:<versao> .                      (aplicação, Next.js standalone)
#   docker build --target migracao -t governorweb-migracao:<versao> .   (migrações do banco)
#   docker build --target coletor -t governorweb-coletor:<versao> .     (processo coletor)

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS dependencias
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=dependencias /app/node_modules ./node_modules
COPY . .
# A geração do cliente não conecta no banco; a variável só satisfaz o prisma.config.ts.
RUN DATABASE_URL_MIGRATE="postgresql://build@localhost/build" npx prisma generate && npx next build

# ─── Tarefas de banco: migração (roles + prisma migrate deploy) e bootstrap.
#     Nunca roda junto com a aplicação. ───
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS migracao
WORKDIR /app
# Cliente psql da versão atual do Alpine (compatível com o servidor 16 e com \getenv)
# e raízes públicas para verificar o TLS do Azure PostgreSQL.
# apk upgrade aplica correções do Alpine publicadas depois do digest fixado
# (ex.: busybox CVE-2026-124747), sem esperar a imagem base ser republicada.
RUN apk upgrade --no-cache && apk add --no-cache postgresql-client ca-certificates
COPY --from=dependencias --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json prisma.config.ts ./
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node infra/db ./infra/db
COPY --chown=node:node scripts/bootstrap.ts ./scripts/bootstrap.ts
# O npm e o corepack que vêm na imagem base não são usados em execução e trazem
# dependências próprias (ex.: node-tar) com CVEs. Saem da imagem final.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
USER node
# Baixa os binários do Prisma no build, para a migração não depender de internet ao rodar.
RUN DATABASE_URL_MIGRATE="postgresql://x@localhost/x" node_modules/.bin/prisma version > /dev/null
CMD ["sh", "infra/db/migrar.sh"]

# ─── Coletor: processo separado da web, o único que fala com os tenants ───
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS coletor
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/src ./src
COPY --chown=node:node package.json tsconfig.json ./
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
 && apk upgrade --no-cache
USER node
CMD ["node_modules/.bin/tsx", "--conditions=react-server", "src/coletor/index.ts"]

# ─── Aplicação (padrão: último estágio) ───
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS execucao
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
# Usuário sem privilégio; o sistema de arquivos pode rodar como somente leitura
# (montar /app/.next/cache e /tmp como tmpfs).
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
# O npm e o corepack que vêm na imagem base não são usados em execução e trazem
# dependências próprias (ex.: node-tar) com CVEs. Saem da imagem final.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
 && apk upgrade --no-cache
USER node
EXPOSE 3000
CMD ["node", "server.js"]
