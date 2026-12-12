# Configuração do repositório no GitHub

Estas configurações não ficam no código: o mantenedor faz à mão, uma vez, depois do primeiro push. Elas alimentam a nota do OpenSSF Scorecard.

## Settings > General

- [ ] Descrição: `Governança de identidade e postura de nuvem, somente leitura, para Microsoft e Google Workspace`
- [ ] Tópicos: `identity-governance`, `ispm`, `cspm`, `entra-id`, `microsoft-365`, `google-workspace`, `azure`, `security`, `lgpd`, `nextjs`, `typescript`
- [ ] Social preview: `docs/imagens/social-preview.png` (Settings > General > Social preview)
- [ ] Desmarcar Wikis e Projects se não forem usados

## Settings > Branches (ou Rulesets) para `main`

- [ ] Exigir pull request antes do merge
- [ ] Exigir que os checks do CI passem: `Lint, tipos e testes`, `Testes de banco (RLS e auditoria)`, `Semgrep (OWASP)`, `Segredos (gitleaks)`, `Trivy (dependências, IaC e imagem)`, `SBOM (CycloneDX)` e o job do CodeQL (obrigatório: a geração do Prisma e o Semgrep só são validados aqui)
- [ ] Bloquear force push e exclusão da branch
- [ ] Exigir histórico linear

## Settings > Code security

- [ ] Dependency graph
- [ ] Dependabot alerts e Dependabot security updates
- [ ] Secret scanning com **push protection**
- [ ] Code scanning (CodeQL), configurado pelo workflow do repositório
- [ ] **Private vulnerability reporting** (é o canal do SECURITY.md)

## Settings > Actions > General

- [ ] Workflow permissions: **Read repository contents** (padrão mínimo)
- [ ] Desmarcar "Allow GitHub Actions to create and approve pull requests"

## Releases

- [ ] Cada etapa publicada com tag (`v0.1.0`, `v0.2.0`…) e notas de release copiadas do CHANGELOG
