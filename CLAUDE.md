# GovernorWeb — contexto do projeto

Plataforma open source (licença MIT) de governança de identidade e postura de nuvem, **somente leitura**, para Microsoft (Entra ID, M365, Azure, Azure DevOps, AD on-premises) e Google Workspace. Projeto pessoal de portfólio de Patrick Figueiredo Alexandrino, no mesmo padrão do GRCWeb (palexandrino/GRCWeb).

Pergunta central que o produto responde: **quem é esta pessoa, a que ela tem acesso em todos os tenants, quais devices são dela e o que ela fez**, numa tela só.

Visão detalhada do produto e da arquitetura: [docs/arquitetura.md](docs/arquitetura.md). Este arquivo é o resumo operacional.

## Regras inegociáveis

1. **Somente leitura.** Nenhum conector escreve, cria, altera ou apaga nada nos tenants monitorados. Todo acesso externo passa por um cliente HTTP único com allowlist: GET liberado; POST só para endpoints de consulta (Azure Resource Graph, Cost Management query, Graph `$batch` contendo apenas GET). Existe um teste por conector que tenta uma escrita e exige que falhe.
2. **Nenhum segredo de cliente no banco.** O acesso aos tenants usa app multi-tenant com certificado ou federated credential (managed identity no Azure). Google: service account com domain-wide delegation e escopos `.readonly`, sem chave JSON quando possível (workload identity federation).
3. **Isolamento por organização** com Row-Level Security (FORCE) no PostgreSQL. Todo acesso a dado de organização passa por `comOrganizacao` (src/lib/db/prisma.ts), que define o contexto só para a transação. A aplicação usa a role `governorweb_app`, que não é dona das tabelas. As migrações são SQL escrito à mão. Nada de schema-per-tenant. Não usar o middleware `$use` (descontinuado).
4. **Log de auditoria da plataforma** append-only, com hash encadeado sobre o conteúdo completo do evento e tratamento de concorrência. Registra inclusive quem consultou a timeline de quem.
5. **LGPD:** logs de atividade são dado pessoal. Retenção configurável, acesso à timeline restrito ao perfil autorizado.
6. **Sem dados reais de empregador** em código, testes, fixtures, prints ou commits. Desenvolvimento só com tenants de laboratório próprios.
7. Nenhuma remediação automática. O produto aponta, recomenda e exporta; quem age é o processo do cliente.

## Padrão de segurança e qualidade

Este é o portfólio de um consultor de segurança. O repositório precisa passar pela revisão de um auditor exigente: uma vulnerabilidade, um segredo vazado ou uma má prática no GitHub pesa mais aqui do que num projeto comum.

**Referências:** OWASP ASVS 5.0 nível 2 (nível 3 para autenticação, sessão, criptografia e logs), OWASP Top 10, OWASP API Security Top 10, CWE Top 25, NIST SSDF (SP 800-218), OpenSSF Scorecard.

### Ciclo de cada bloco

1. **Ameaças primeiro.** Se o bloco cria ou muda uma fronteira de confiança (rota, Server Action, conector, webhook, upload, fila), fazer uma análise STRIDE curta e registrar em `docs/threat-model.md`.
2. **Implementar** seguindo as regras de código abaixo.
3. **Autorrevisão de segurança antes de dizer que está pronto.** Responder ao checklist abaixo na resposta, item por item, e rodar `/security-review` no Claude Code.
4. **Testes negativos**, não só os de caminho feliz: acesso a dado de outra organização (IDOR), papel sem permissão, entrada malformada, tentativa de escrita no tenant, RLS sem contexto de organização.
5. **Nada de achado alto ou crítico aberto.** Se algo ficar para depois, registrar em `docs/security-exceptions.md` com motivo, risco e prazo.

**Checklist de autorrevisão:**
- [ ] Toda rota e Server Action exige sessão, checa papel e organização, e valida a entrada com Zod
- [ ] Nenhuma query usa `$queryRawUnsafe` ou concatena string; SQL cru só por template tag
- [ ] Nenhum segredo, token, header `Authorization` ou dado pessoal desnecessário em log, erro, resposta ou commit
- [ ] Erro para o usuário é genérico; detalhe só no log interno, com correlation id
- [ ] Chamada externa só para host da allowlist; webhook de saída bloqueia IP privado, loopback e metadata (169.254.169.254)
- [ ] Sem `eval`, `new Function`, `dangerouslySetInnerHTML` ou `any`
- [ ] Rate limit nas rotas de login, API e exportação
- [ ] Dependência nova justificada: manutenção ativa, sem CVE aberta, licença compatível com MIT
- [ ] Testes negativos escritos e passando
- [ ] `docs/permissions.md` atualizado se entrou permissão nova

### Regras de código

- TypeScript `strict`, ESLint com `eslint-plugin-security`, sem `any`.
- Headers: CSP com nonce, HSTS, `X-Content-Type-Options`, `frame-ancestors 'none'`, `Referrer-Policy`, `Permissions-Policy`.
- Cookies `Secure`, `HttpOnly`, `SameSite`, com prefixo `__Host-`; sessão curta; MFA obrigatório para Admin.
- Rotas de API próprias checam `Origin` (CSRF). Server Actions mantêm a proteção nativa ligada.
- Criptografia só com `node:crypto` e algoritmos atuais (AES-256-GCM, SHA-256 ou superior). Nada de criptografia caseira.
- Containers: imagem mínima, usuário não root, filesystem só leitura, nenhum segredo na imagem.
- IaC (Bicep): PostgreSQL sem acesso público, TLS 1.2+, Key Vault com RBAC, managed identity, diagnóstico ligado.
- Lockfile versionado, versões fixas e Dependabot ativo.

### CI obrigatório (tudo verde antes de cada versão)

Lint e `tsc`, testes, CodeQL, Semgrep (regras OWASP), gitleaks (também no pre-commit), OSV-Scanner ou `npm audit`, Trivy (imagem e IaC), SBOM CycloneDX, OpenSSF Scorecard.

### Higiene do repositório no GitHub

- Arquivos: `README.md`, `LICENSE` (MIT), `SECURITY.md` (como reportar vulnerabilidade de forma privada), `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md` (Keep a Changelog + SemVer), templates de issue e PR, `CODEOWNERS`, `dependabot.yml`, `.editorconfig`.
- `.env` nunca versionado: só `.env.example`, com valores fictícios. Conferir o `.gitignore` antes do primeiro commit.
- Badges só do que é real (CI, CodeQL, Scorecard, licença).
- Versões com tag (`v0.1.0`…) e notas de release.
- Configurações que o autor faz à mão no GitHub ficam listadas em `docs/github-setup.md`: proteção da branch `main` com CI obrigatório, secret scanning com push protection, Dependabot alerts e private vulnerability reporting.

## Stack

| Camada | Escolha |
| --- | --- |
| Web | Next.js (App Router), TypeScript, Tailwind, NextAuth v4 (OIDC Entra ID ou Google) com TOTP obrigatório para todos os operadores, Zod |
| Coletores | Node.js/TypeScript, processo separado da web (`npm run coletor`); clientes enxutos de token, Graph e Admin SDK sobre o `fetchSomenteLeitura` (sem SDKs, que trazem cliente HTTP próprio; decisão em docs/security-exceptions.md) |
| Fila e agendamento | Tabela `coleta` com `FOR UPDATE SKIP LOCKED` e RLS (sem pg-boss, que exigiria `CREATE` para a role da aplicação) |
| Banco | PostgreSQL 16, Prisma, RLS, partição mensal da tabela de eventos, índices BRIN por tempo |
| Regras | Declarativas (postura: baselines CISA SCuBA e testes do Maester; detecção: estilo Sigma sobre a timeline) |
| M365 avançado | Container PowerShell opcional (Exchange e Teams), desligado por padrão |
| Coletor AD on-prem | Container leve, LDAPS só leitura, conexão só de saída (HTTPS) |
| Esquema de eventos | Normalizado em OCSF |
| Implantação | Docker Compose local; Bicep para Azure Container Apps ou App Service + PostgreSQL Flexible Server + Key Vault + NAT Gateway |
| CI | GitHub Actions: lint, testes, CodeQL, Dependabot, Trivy, SBOM |

## Módulos

| ID | Módulo | Etapa |
| --- | --- | --- |
| M1 | Conectores e onboarding (Microsoft, Google, Azure DevOps, AD on-prem) | 1a |
| M2 | Identity 360: pessoa unificada, contas, grupos, roles, RBAC, MFA, licenças | 1a |
| M3 | Timeline de atividade por pessoa, com retenção própria | 1a |
| M4 | Postura de identidade + contas órfãs entre sistemas | 1a |
| M10 | AD on-premises: higiene e indicadores de exposição | 1b |
| M11 | Certificados e segredos (só metadados, nunca o valor) | 1b |
| M13 | Devices vinculados à pessoa (AD, Entra, Intune opcional, Google). Não é MDM | 1b |
| M12 | Detecção de ameaças e score de risco por pessoa | 1c |
| M8 | Drift entre coletas e alertas | 1c |
| M5 | Revisão de acesso (decisão vira evidência; revogação é recomendação) | 1c |
| M14 | Integrações de saída: Sentinel, syslog/CEF, webhook, tickets | 1c |
| M6 | CSPM Azure via Resource Graph, custo e forecast | 1d |
| M7 | Postura M365 e Google Workspace (SCuBA + Maester) | 1d |
| M9 | Ponte GRC: catálogo de métricas e API para o GRCWeb | Fase 2 |

Fora de escopo por enquanto: agentes de IA como identidade, AWS e GCP.

## Fases

- **Fase 0 — Fundação:** repositório, CI, Bicep, Auth.js com MFA, RLS, log de auditoria encadeado, cliente HTTP com allowlist, tenants de laboratório. Gate: o teste de escrita falha em todos os conectores.
- **Fase 1 — Plataforma:** etapas 1a → 1b → 1c → 1d, cada uma publicada como versão (v0.1 a v0.4). Gate: uma pessoa com contas, devices, acessos, eventos e risco numa tela.
- **Fase 2 — Ponte GRC** com o GRCWeb.

## Como trabalhar neste repositório

- Blocos pequenos e incrementais. Nunca gerar o sistema inteiro de uma vez.
- Antes de cada bloco, dizer o que vai fazer e quais arquivos vai tocar; depois, o que mudou e como testar.
- Sempre incluir os comandos de terminal necessários (Prisma, npm, Docker).
- Código modular, tipado, com comentários em português onde a lógica não for óbvia.
- Toda permissão nova de API entra na tabela pública `docs/permissions.md` (permissão → para quê → como revogar).
- Commits pequenos, mensagem em português, no padrão `tipo: descrição`.
- Revisão de segurança faz parte de cada bloco (seção "Padrão de segurança e qualidade"). Bloco sem autorrevisão não está pronto.
- O autor publica pelo GitHub Desktop: não fazer push nem criar repositório remoto.
