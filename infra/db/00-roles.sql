-- GovernorWeb: roles do PostgreSQL
--
-- Execute antes das migrações, como superusuário (local) ou administrador do servidor (Azure).
-- Pode rodar de novo: cria as roles se faltarem e sempre reaplica as senhas.
--   Local/CI:  psql -v owner_password=... -v app_password=... -v coletor_password=... -f infra/db/00-roles.sql
--   Azure:     infra/db/migrar.sh passa verificadores SCRAM pelas variáveis de ambiente
--              GW_OWNER_SECRET, GW_APP_SECRET e GW_COLETOR_SECRET (senha em texto nunca
--              chega ao servidor nem à linha de comando).
--
-- governorweb_owner:   dono do schema. Usado só para migrações (DATABASE_URL_MIGRATE).
-- governorweb_app:     usado pela aplicação web (DATABASE_URL da web). NÃO é dono das tabelas,
--                      não tem BYPASSRLS e só recebe os privilégios concedidos nas migrações.
--                      Por isso a Row-Level Security vale sempre para ele.
-- governorweb_coletor: usado só pelo processo coletor (DATABASE_URL do coletor), com os mesmos
--                      atributos da role da web e privilégios próprios (issue #52). Nasce sem
--                      login; ganha login com coletor_password. Sem a variável, fica como está.

\set ON_ERROR_STOP on

\if :{?owner_password}
\else
\getenv owner_password GW_OWNER_SECRET
\endif
\if :{?app_password}
\else
\getenv app_password GW_APP_SECRET
\endif
\if :{?coletor_password}
\else
\getenv coletor_password GW_COLETOR_SECRET
\endif

SELECT format('CREATE ROLE governorweb_owner LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', :'owner_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'governorweb_owner') \gexec

SELECT format('CREATE ROLE governorweb_app LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'governorweb_app') \gexec

SELECT 'CREATE ROLE governorweb_coletor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'governorweb_coletor') \gexec

-- Sempre reaplica as senhas: trocar a senha no deploy precisa valer no banco também.
SELECT format('ALTER ROLE governorweb_owner PASSWORD %L', :'owner_password') \gexec
SELECT format('ALTER ROLE governorweb_app PASSWORD %L', :'app_password') \gexec
-- Coletor: com senha, login liberado. Senha vazia explícita (-v coletor_password=) desliga o login e
-- apaga a senha. Sem a variável, a role fica como está: um deploy sem a senha do coletor (variante
-- Web App, por exemplo) não derruba um coletor que já existe.
\if :{?coletor_password}
SELECT CASE WHEN :'coletor_password' = '' THEN 'ALTER ROLE governorweb_coletor NOLOGIN PASSWORD NULL'
            ELSE format('ALTER ROLE governorweb_coletor LOGIN PASSWORD %L', :'coletor_password') END \gexec
\endif

-- No Azure Database for PostgreSQL o administrador não é superusuário: ele precisa
-- ser membro da role dona para transferir o schema e ajustar privilégios padrão.
-- (No PostgreSQL 16, quem cria a role recebe a opção de concedê-la.)
GRANT governorweb_owner TO CURRENT_USER;

-- O schema public pertence ao owner; o app só consegue usar o que for concedido.
ALTER SCHEMA public OWNER TO governorweb_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO governorweb_app, governorweb_coletor;

-- Sessões da aplicação e das migrações em UTC (a aplicação também pede TimeZone=UTC na
-- conexão; o padrão na role cobre conexões por PgBouncer, que recusa o parâmetro "options").
ALTER ROLE governorweb_app SET TimeZone = 'UTC';
ALTER ROLE governorweb_coletor SET TimeZone = 'UTC';
ALTER ROLE governorweb_owner SET TimeZone = 'UTC';

-- O app nunca cria objetos, nem tabelas temporárias (que poderiam mascarar
-- tabelas reais dentro de funções que não fixam search_path).
REVOKE CREATE ON SCHEMA public FROM governorweb_app, governorweb_coletor;
SELECT format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('REVOKE TEMPORARY ON DATABASE %I FROM governorweb_app, governorweb_coletor', current_database()) \gexec

-- Funções criadas em migrações futuras nascem SEM execução para PUBLIC;
-- cada migração concede EXECUTE explicitamente a quem usa (web ou coletor).
-- Sem "IN SCHEMA": privilégio padrão por schema só acrescenta, não revoga o padrão global.
ALTER DEFAULT PRIVILEGES FOR ROLE governorweb_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
