# Modelo de ameaças

Análise STRIDE das fronteiras de confiança do GovernorWeb. Este arquivo é atualizado a cada bloco que cria ou altera uma fronteira.

## Ativos

| Ativo | Por que importa |
| --- | --- |
| Credencial do app coletor (certificado ou federated credential) | Dá leitura em todos os tenants que consentiram |
| Inventário de identidades, acessos e devices | Mapa de ataque pronto para um invasor |
| Timeline de atividade | Dado pessoal (LGPD) e evidência forense |
| Log de auditoria da plataforma | Prova de quem viu o quê dentro do GovernorWeb |
| Segredo TOTP dos operadores | Segundo fator do painel |

## Fronteiras de confiança

1. Navegador do operador → aplicação web
2. Aplicação web → PostgreSQL
3. Coletor → APIs dos tenants (Microsoft Graph, Azure Resource Manager, Google APIs)
4. Coletor on-premises (AD) → GovernorWeb, só de saída
5. GovernorWeb → destinos de saída (SIEM, webhook, ticket)
6. Operador do deploy → Azure (Resource Manager, Key Vault, tarefas de banco)

O diagrama de onde fica cada segredo, em relação a essas fronteiras, está em [arquitetura.md](arquitetura.md#onde-fica-cada-segredo).

## Análise STRIDE (Fases 0, 1a e início da 1b, até a v0.2.0-alpha.2)

| # | Fronteira | Ameaça | Categoria | Mitigação | Estado |
| --- | --- | --- | --- | --- | --- |
| T1 | 1 | Sessão roubada ou forjada | Spoofing | JWT cifrado (JWE) em cookie `__Secure-`, HttpOnly, SameSite; inatividade de 2 h e limite absoluto de 12 h; revogação por versão de sessão (logout invalida todos os tokens); TOTP obrigatório para todos | Fase 0 |
| T2 | 1 | XSS injetando script no painel | Tampering | CSP com nonce e `strict-dynamic`; React escapa saída; `dangerouslySetInnerHTML` proibido no lint | Fase 0 |
| T3 | 1 | Clickjacking | Tampering | `frame-ancestors 'none'` e `X-Frame-Options: DENY` | Fase 0 |
| T4 | 1 | Força bruta ou replay no TOTP | Spoofing | Limite por operador (5 em 15 min e 15 por dia); gravação atômica do passo usado; eventos TOTP_FALHOU e TOTP_BLOQUEADO no log de segurança | Fase 0 |
| T5 | 2 | Operador de uma organização lê dados de outra (IDOR) | Information disclosure | RLS com FORCE e role de app não dona das tabelas; contexto de organização por transação; testes negativos | Fase 0 |
| T6 | 2 | Alteração ou apagamento do log de auditoria | Repudiation | Append-only (sem UPDATE/DELETE para a app e triggers que recusam); hash encadeado sobre o conteúdo canônico versionado; funções com search_path fixo e sem tabela temporária para a app. Âncora externa da cabeça da cadeia: ver docs/security-exceptions.md | Fase 0 (âncora: Fase 1a) |
| T7 | 2 | SQL injection | Tampering | Prisma parametrizado; `$queryRawUnsafe`/`$executeRawUnsafe` proibidos por regra de lint; SQL cru só por template tag | Fase 0 |
| T8 | 3 | Bug ou código malicioso faz o coletor escrever num tenant | Tampering / Elevation | Permissões só de leitura; cliente HTTP único com allowlist de host, método, caminho e cabeçalhos; corpos validados com esquema estrito e re-serializados; lint proíbe fetch/http direto nos coletores; teste de escrita por conector | Fase 0 |
| T9 | 3 | SSRF: o coletor é induzido a chamar um host interno | Information disclosure | Allowlist fechada de hosts; HTTPS obrigatório; sem redirecionamento automático para fora da lista | Fase 0 |
| T10 | 3 | Vazamento da credencial do app coletor | Spoofing | Sem client secret; certificado no Key Vault ou federated credential; nada no banco | Fase 0 |
| T11 | 5 | Webhook de saída aponta para rede interna | Information disclosure | Bloqueio de IP privado, loopback e metadata; só HTTPS | Fase 1c |
| T12 | 4 | Coletor on-premises falsificado envia dados forjados | Spoofing / Tampering | Credencial por coletor, mTLS ou token assinado de curta duração | Fase 1b |
| T13 | todas | Token, segredo ou dado pessoal em log | Information disclosure | Logger estruturado (src/lib/log.ts) com redação de campos sensíveis; erros genéricos para o usuário | Fase 0 |
| T14 | todas | Dependência comprometida | Tampering | Lockfile, Dependabot, OSV-Scanner, SBOM, OpenSSF Scorecard | Fase 0 |
| T15 | 1 | Convidado B2B ou conta com e-mail igual vira administrador | Elevation | Login Entra recusa convidados (claim `idp`); bootstrap e privilégios usam o id estável do operador, nunca o e-mail | Fase 0 |
| T17 | 6 | Senha de banco ou segredo da aplicação vaza no histórico do deploy | Information disclosure | Parâmetros `@secure()` lidos de variáveis de ambiente; nenhum output com segredo; segredos gravados direto no Key Vault; container da tarefa de banco apagado ao fim | Fase 0 |
| T18 | 2 | Outro workload na VNet (ou rede conectada por peering) alcança o banco ou o Key Vault | Elevation / Information disclosure | Banco e Key Vault sem acesso público; NSG libera 5432 só para aplicação e migração e 443 do Key Vault só para a aplicação | Fase 0 |
| T19 | 1 | Painel exposto para a internet inteira | Spoofing | Restrição de IP obrigatória (Container Apps e App Service); o script e o template recusam faixa `/0`; SCM do App Service segue as mesmas regras e sem publicação básica | Fase 0 |
| T20 | 6 | Senha de role em texto aparece em log do PostgreSQL ou na linha de comando | Information disclosure | Servidor recebe só verificador SCRAM-SHA-256; senhas passam por variável de ambiente; TLS verificado (`verify-full`, `sslaccept=strict`) | Fase 0 |
| T21 | 2 | Versão nova sobe contra esquema antigo ou migração falha em silêncio | Tampering | Deploy em três etapas; a aplicação só é atualizada depois de a migração terminar com código 0 | Fase 0 |
| T22 | 2 | LEITOR consulta a atividade das pessoas sem autorização (LGPD) | Information disclosure | Política de RLS de leitura da timeline exige ADMIN ou `acesso_timeline`; só ADMIN concede (RLS de `membro`); cada consulta e exportação vai para a auditoria encadeada | Fase 1a |
| T23 | 3 | Resposta maliciosa ou gigante da fonte (paginação infinita, texto com controle, IP inválido) | Tampering / DoS | Limite de páginas por recurso; `nextLink` precisa continuar no mesmo host (e a allowlist confere de novo); textos cortados e sem caractere de controle; IP validado; colunas com CHECK de tamanho | Fase 1a |
| T24 | 3 | Mensagem de erro do provedor vaza para a tela ou para o banco | Information disclosure | Só mensagens produzidas pelo GovernorWeb são gravadas na coleta; resposta crua do provedor nunca é repassada | Fase 1a |
| T25 | 2 | Coleta de uma organização grava dados em outra | Tampering | A fila devolve só identificadores; gravação dentro de `comOrganizacao`; chaves estrangeiras compostas `(organizacao_id, id)`; teste de escrita cruzada | Fase 1a |
| T26 | 1 | Exportação da timeline abre fórmula maliciosa na planilha de quem baixou | Tampering | Células que começam com `=`, `+`, `-`, `@`, tab ou CR (inclusive depois de espaços e nas formas de largura cheia) viram texto; `nosniff` e `attachment` | Fase 1a |
| T27 | 2 | Contas de pessoas diferentes unificadas pela mesma matrícula, misturando timelines (LGPD) | Information disclosure | Matrícula e e-mail precisam concordar; conflito suspende o vínculo automático e vira constatação para vínculo manual | Fase 1a |
| T28 | 3 | Coleta que voltou para a fila roda em dois processos e um grava por cima do outro | Tampering | Lock por conector na gravação; encerramento só grava se a tentativa ainda for a vigente | Fase 1a |
| T29 | 2 | Site externo dispara a exportação da timeline com o cookie da vítima | Spoofing / Repudiation | Exportação exige `Sec-Fetch-Site: same-origin` | Fase 1a |
| T30 | 2 | Processo web comprometido lê as chaves dos tenants | Information disclosure | Chaves só no `.env.coletor`; no Azure, identidades separadas para web e coletor e *Key Vault Secrets User* por segredo (nunca no cofre inteiro); o script de implantação remove a atribuição antiga antes e depois da etapa de segredos e aborta se a web tiver qualquer papel de dados do cofre fora dos próprios segredos (inclusive herdado); coletor sem ingress; a web recebe apenas o client ID público; CI falha se a infra violar essas regras (`scripts/verificar-infra.mjs`, que expande variáveis e cobre todos os papéis de dados do Key Vault, Owner e User Access Administrator) e testa o próprio verificador com mutações (`scripts/verificar-infra-mutacoes.mjs`) | Fase 1a, v0.2.0-alpha.2 |
| T31 | 3 | Tabela de heartbeat (global) expõe nomes de máquina do coletor a todas as organizações | Information disclosure | A aplicação só lê a tabela para mostrar "ativo" ou "sem sinal"; o nome da instância nunca vai para a tela; escrita só pela função `coletor_heartbeat` (no máximo 50 instâncias), sem INSERT/DELETE direto | v0.1.1 |
| T32 | 2 | Parâmetros de filtro da timeline usados para injeção ou para burlar a RLS | Tampering / Information disclosure | Filtros validados com Zod (tamanho máximo, IP com `isIP`, datas, enums) e passados ao Prisma como parâmetros; consulta dentro de `comOrganizacao` com a política de timeline; filtros registrados na auditoria; "sobre a pessoa" só casa alvo do tipo usuário no mesmo conector da conta, para não atribuir a ela eventos de grupos, apps ou de outro tenant | v0.1.1 |
| T33 | 3 | Teste de acesso usado para martelar o provedor ou mascarar falhas | Denial of service | Mesmo limite das coletas (10 por 10 minutos por operador) e uma coleta ativa por conector; teste faz uma leitura só e fica no histórico e na auditoria (`CONECTOR_TESTADO`) | v0.1.1 |
| T34 | 2 | Inventário de aplicativos vira um cofre de segredos de clientes | Information disclosure | O Graph não devolve o valor de segredos e devolve `key` nulo em listagens; o mapeador copia só tipo, nome, início e fim (descarta `key` e `hint`); o modelo só tem colunas de metadados; teste de unidade garante que um `key` presente na resposta não chega ao snapshot. No Google, `fields=` limita a resposta aos campos usados (sem IMEI, serial, MAC ou apps) | v0.2.0-alpha.1 |
| T35 | 2 | Permissão revogada ou licença vencida apaga o inventário e "resolve" constatações sem o problema ter sido corrigido | Tampering / Repudiation | Leitura negada (403) não vira lista vazia: a parte não lida fica fora do snapshot e a persistência só remove itens dos tipos e origens efetivamente lidos; campos que só o Intune informa (criptografia) ficam intocados quando ele não é lido, para a constatação não ser "resolvida" sem correção; tenant sem Intune (HTTP 400) é tratado como parte opcional; chaves de constatação usam o id da credencial na origem, estável entre coletas; testes de banco cobrem 403 em Intune, devices e aplicativos e duas coletas seguidas | v0.2.0-alpha.1 |
| T37 | 2 | Conector do Azure DevOps vira caminho de escrita ou exige privilégio de administrador | Elevation of privilege / Tampering | Mesmo app e certificado (sem PAT); allowlist só com GET nos hosts do DevOps e casos novos no teste de escrita bloqueada (licença, usuário, membro de grupo, grupo, PAT); service principal na organização como Stakeholder, nunca *Project Collection Administrators*; metadados de PAT fora por exigirem admin da coleção; nome da organização e descritores de grupo validados antes de montar a URL; leitura de usuários e grupos obrigatória, lista de usuários vazia e excesso de grupos abortam a coleta (nada de snapshot parcial apagando grupos e admins); admin da coleção só pelo grupo com o prefixo da organização; licença pendente ou remoção no DevOps não marca as contas do Entra e do Google como órfãs (só fontes de identidade valem como desligamento) | v0.2.0-alpha.2 |
| T39 | 2 | Credencial federada do coletor usada para assinar outro JWT pela service account com delegação (escopo de escrita, outra audiência) ou chave do Google vazada | Elevation of privilege / Information disclosure | Sem chave fora do Google (federação, E6 encerrada); allowlist valida o payload do `signJwt` (emissor igual à service account do caminho, audiência fixa do token, só a lista exata de escopos somente leitura, até 1 hora e ancorada no relógio, sem campos extras nem `delegates`) e a troca no STS (só os parâmetros documentados), e não libera `generateAccessToken` nem `signBlob`; provedor do pool com *attribute condition* obrigatória no `sub` e no `tid` da identidade do coletor; app do Entra com atribuição obrigatória; papel customizado só com `signJwt` na service account; migração de chave com guia e aviso no deploy | v0.2.0-alpha.3 |
| T38 | 2 | Admin de uma organização cadastra o tenant, o domínio ou a organização do DevOps de outro cliente da mesma instância e lê os dados dele pelo app multi-tenant compartilhado | Information disclosure / Spoofing | **Aberto.** Hoje o cadastro não exige prova de posse. Mitigação planejada (#42): allowlist de tenants, domínios e organizações por organização, definida pelo operador da plataforma, e recusa do mesmo identificador externo em duas organizações. Até lá: uma instância por cliente | v0.2.0-alpha.2 |
| T36 | 3 | Escopos extras do Google (devices) aumentam o impacto de um vazamento do token | Elevation of privilege | Escopos `.readonly`; token de devices pedido à parte, com vida curta, sem cache em disco; falta de autorização na delegação só desliga o inventário | v0.2.0-alpha.1 |
| T16 | 2 | Membro LEITOR se promove ou lê o segredo MFA de outro | Elevation / Information disclosure | Escrita em `membro` exige ADMIN pela própria RLS; MFA em tabela visível só ao dono | Fase 0 |
