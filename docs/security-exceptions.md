# Exceções de segurança

Achados conhecidos que ainda não foram corrigidos, com justificativa, risco e prazo. Um achado de severidade alta ou crítica não fica aqui por mais de 30 dias.

| ID | Data | Achado | Severidade | Justificativa | Mitigação até a correção | Prazo |
| --- | --- | --- | --- | --- | --- | --- |
| E1 | 2026-12-11 | Cadeia de auditoria sem âncora externa: a role dona do banco poderia reescrever ou truncar o log e recalcular os hashes | Média | A âncora depende do armazenamento imutável (Blob com política de imutabilidade) que entra com os coletores | A role dona não é usada pela aplicação e sua credencial não fica no Key Vault do app. Até a automação, exportar `auditoria_cabeca()` manualmente após cada versão e guardar fora do banco | Fase 1a |
| E2 | 2026-12-11 | Imagens base fixadas por tag, não por digest (`node:22-alpine` no Dockerfile, `postgres:16-alpine` no CI e no docker-compose) | Baixa | O ambiente de desenvolvimento não alcança o Docker Hub para resolver os digests | Dependabot de Docker ativo; Trivy varre as imagens da aplicação e da migração. **Condição:** fixar por digest no primeiro push (`docker buildx imagetools inspect node:22-alpine`) | Primeiro push |
| E3 | 2026-12-11 | Sem controle de saída de rede (NSG/firewall) para os coletores | Média | Ainda não há coletor em produção | A allowlist do cliente HTTP é a barreira. O NAT Gateway dá IP de saída fixo, mas não filtra destino. **Condição de entrada:** nenhum coletor vai para produção sem egress controlado no Bicep | Primeiro coletor |
| E4 | 2026-12-11 | Rate limit em memória (vale por instância) | Baixa | Implantação de referência roda com 1 réplica | `maxReplicas: 1` no Bicep; um restart zera os contadores (inclusive o diário de falhas de TOTP). Migrar para armazenamento compartilhado antes de escalar | Fase 1c |
| E5 | 2026-12-11 | Geração do cliente Prisma e regras Semgrep validadas só no CI | Baixa | O ambiente de desenvolvimento bloqueia os downloads de binaries.prisma.sh e semgrep.dev | RLS e auditoria testadas direto no PostgreSQL; a proteção da `main` exige os checks do CI antes do merge (docs/github-setup.md) | Primeiro push |

## Decisões registradas

| Data | Decisão | Motivo |
| --- | --- | --- |
| 2026-12-11 | Override de `effect` para 3.22.6 | O CLI do Prisma 7.10.1 traz `effect` 3.20.0, afetado por ReDoS (GHSA-7589-6fvf-x4pw, severidade alta). A 3.22.6 é da mesma versão principal e corrige a falha. Uso só em desenvolvimento, mas o alerta não fica aberto. |
| 2026-12-11 | Auditoria independente da Fase 0 | 1 achado alto, 7 médios e 9 baixos. Todos corrigidos com teste de regressão, exceto os itens E1 a E5 acima. |
| 2026-12-12 | Allowlist do gitleaks (`.gitleaks.toml`) para os IDs das roles nativas Key Vault Secrets User e AcrPull | São identificadores públicos e fixos do Azure; a regra `generic-api-key` os confundiu com chave por causa do nome da variável. Exceção por valor exato, não por arquivo. |
| 2026-12-11 | Revisão independente da implantação Azure | 2 achados altos (subnet delegada em ambiente só Consumption; migração não bloqueante), 3 médios e 10 baixos. Corrigidos, exceto o item E2. Bootstrap passou a rodar dentro da rede privada, com só a credencial da role dona. |
| 2026-12-11 | Reverificação da auditoria | 13 itens fechados; B5 (privilégios padrão) e as regressões (limite diário contando acertos, cabeçalhos do SDK do Graph) corrigidos com teste. Risco residual aceito: a função de login cria operador para qualquer sujeito válido; sem vínculo de membro, ele não acessa nada. |
