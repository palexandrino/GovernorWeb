# Como contribuir

Obrigado pelo interesse no GovernorWeb. Contribuições são bem-vindas, desde que respeitem as regras abaixo.

## Antes de começar

- Leia o [CLAUDE.md](CLAUDE.md): ele traz as regras inegociáveis (somente leitura, nenhum segredo de cliente no banco, isolamento por RLS) e o padrão de segurança.
- Para mudanças grandes, abra uma issue antes, para alinharmos a abordagem.
- Vulnerabilidades **não** vão em issue pública: siga o [SECURITY.md](SECURITY.md).

## Ambiente local

```bash
cp .env.example .env          # preencha os valores
docker compose up -d db       # PostgreSQL 16 local

# roles do banco (uma vez; pode repetir para trocar senhas)
docker compose exec -T db psql -U postgres -d governorweb \
  -v owner_password=SENHA_OWNER -v app_password=SENHA_APP < infra/db/00-roles.sql

npm ci
npm run prisma:deploy         # migrações com a role dona
npm run dev
```

Use apenas tenants de laboratório próprios. Nunca use dados reais de clientes ou empregadores em código, testes, fixtures, prints ou commits.

## Padrão de código

- TypeScript `strict`, sem `any`.
- Toda entrada é validada com Zod; toda rota checa sessão, papel e organização.
- Comentários em português onde a lógica não é óbvia.
- Toda permissão nova de API entra em [docs/permissions.md](docs/permissions.md).

## Checklist do pull request

- [ ] `npm run lint`, `npm run typecheck`, `npm test` e `npm run test:db` passam.
- [ ] Scripts de shell passam no `shellcheck -x`; templates Bicep compilam sem aviso.
- [ ] Testes negativos para autorização e entradas inválidas.
- [ ] Nenhum segredo, token ou dado pessoal no diff.
- [ ] CHANGELOG atualizado na seção "Não lançado".

## Mensagens de commit

Em português, no formato `tipo: descrição`, com os tipos `feat`, `fix`, `sec`, `docs`, `test`, `refactor`, `chore` e `ci`. Exemplo: `sec: bloqueia webhook para IP privado`.
