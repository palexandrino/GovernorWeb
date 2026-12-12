# Changelog

Todas as mudanças relevantes deste projeto ficam registradas aqui.

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o projeto usa [Versionamento Semântico](https://semver.org/lang/pt-BR/).

## [Não lançado]

### Adicionado
- Fase 0 (Fundação): estrutura do repositório, política de segurança, cabeçalhos de segurança e configuração estrita de TypeScript e ESLint.
- Cliente HTTP somente leitura com allowlist de host, método e caminho, e teste de escrita bloqueada por conector.
- Banco com Row-Level Security (FORCE), role de aplicação sem posse das tabelas e contexto por transação.
- Log de auditoria append-only com hash encadeado calculado pelo banco e verificação de integridade.
- Login com Entra ID ou Google, TOTP obrigatório com bloqueio de replay e escolha de organização validada no servidor.
- CI com CodeQL, Semgrep, gitleaks, OSV-Scanner, Trivy, SBOM e OpenSSF Scorecard; Dockerfile sem root.
- Implantação no Azure por Container Apps (workload profiles) ou App Service (Web App), com base comum em módulo, NAT Gateway, NSGs, segredos gravados no Key Vault a partir de parâmetros seguros e `implantar.sh` em três etapas (base, migração aguardada e verificada em Container Instances privado, aplicação).

### Corrigido
- Imagens base fixadas por digest (Dockerfile, docker-compose e CI); link direto de reporte privado no SECURITY.md; Dependabot sem saltos de versão principal do `@types/node`.
- Primeira execução do CI no GitHub: geração do cliente Prisma sem `DATABASE_URL_MIGRATE` (job de lint e `docker build`); falso positivo do gitleaks nos IDs públicos de roles do Azure; Dependabot com `cooldown` de 7 dias e sem saltos de versão principal do Node; scripts com quebra de linha LF fixada no `.gitattributes`; cliente Prisma criado no primeiro uso (o `next build` não tem banco); aviso de lint no `scram.mjs`; tipos de rota do Next gerados antes do typecheck (`next typegen`); cliente psql pelo pacote atual do Alpine; npm e corepack removidos das imagens finais (CVEs do node-tar embutido no npm).

### Segurança
- Revisão independente da implantação Azure: migração bloqueante com código de saída verificado e container apagado; senhas das roles reaplicadas a cada deploy e enviadas só como verificador SCRAM; TLS verificado na migração; NSGs no banco e no Key Vault; logs do Container Apps sem chave do workspace; recusa de faixa `/0` no painel; `.dockerignore` cobrindo certificados e estado de IaC.
- Auditoria independente da Fase 0: corpos de consulta validados com esquema estrito e re-serializados; allowlist de cabeçalhos; funções do banco com search_path fixo e app sem tabela temporária; MFA em tabela própria; escrita de membros só por ADMIN; sessão com limite absoluto e revogação; log de eventos de segurança; bootstrap por id estável; recusa de convidados B2B; AES-GCM com tag e IV fixos e id de chave.
