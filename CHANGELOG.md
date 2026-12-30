# Changelog

Todas as mudanças relevantes deste projeto ficam registradas aqui.

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o projeto usa [Versionamento Semântico](https://semver.org/lang/pt-BR/).

## [Não lançado]

## [0.2.0-alpha.1] - 2026-12-31 — início da Fase 1b

### Adicionado
- **Credenciais de aplicativos** (#18): registros de aplicativo (com donos) e service principals com segredo ou certificado, coletados pelo Graph com `Application.Read.All`. Só metadados: tipo, nome, início e fim. Identidades gerenciadas ficam de fora (a chave é girada pelo Azure). Nova tela **Aplicativos**, com filtros de vencidas e de vencimento em 30 dias.
- **Devices da pessoa** (#19): devices do Entra ID (`Device.Read.All`) com donos registrados; Intune opcional (`DeviceManagementManagedDevices.Read.All`) completando criptografia, conformidade e último sync do mesmo aparelho; devices móveis e Chromebooks do Google com escopos `.readonly` próprios. Nova tela **Devices** (filtros por risco e por device sem pessoa) e seção de devices na Pessoa 360. Não é MDM: nada é enviado aos aparelhos.
- **Sete regras de postura**: credencial vencida (alta quando não há outra válida), credencial vencendo em 30 dias, segredo com validade acima de 12 meses, aplicativo com credencial e sem dono, device sem criptografia, device fora de conformidade e device gerenciado sem contato há mais de 30 dias. Cada uma com referência (Microsoft, CISA SCuBA, CIS, PCI DSS, ISO 27001).
- Visão geral com os cartões **Aplicativos com credencial** e **Devices**.
- **Guia de onboarding** (`docs/onboarding.md`, parte de #33): passo a passo para conectar um tenant Microsoft e um Workspace de laboratório, validar com o teste de acesso e conferir o resultado.

### Segurança
- Leitura negada (403) numa fonte não apaga mais o que veio dela antes: a parte não lida fica fora do snapshot e a persistência só remove itens dos tipos de aplicativo e das origens de device efetivamente lidos (ameaça T35). O defeito foi pego pelos próprios testes antes de ir para a `main`.
- **Revisão de segurança independente antes da publicação**, com tudo corrigido: chave das constatações de credencial passou a usar o id da credencial na origem (com o id interno, toda coleta resolvia e reabria a constatação, gerando falsa evidência de correção); sem o Intune lido, a criptografia salva é preservada; tenant sem Intune (HTTP 400) não derruba a coleta; leitura de devices do Google limitada aos campos usados (minimização LGPD); credenciais e vínculos de devices gravados em lote; constatação de device aponta a pessoa de forma determinística e só por conta ativa.
- Os escopos de devices do Google usam token separado: sem autorização na delegação, a coleta de identidade segue e o inventário fica de fora, com aviso (T36).
- Teste garante que o campo `key` de um certificado nunca chega ao snapshot (T34).
- Novas tabelas `aplicativo`, `credencial_aplicativo`, `dispositivo` e `dispositivo_conta` com RLS FORCE, chaves estrangeiras compostas com a organização e cobertura nos testes de isolamento.

## [0.1.1] - 2026-12-31

### Adicionado
- **Busca avançada na timeline** (#34): filtros por envolvimento (feito pela pessoa, sobre a pessoa ou os dois), IP (IPv4 e IPv6), país, aplicativo e período, além de fonte e resultado. Paginação por cursor ("carregar eventos mais antigos"). A exportação CSV/JSON respeita os mesmos filtros, e os filtros usados entram no registro de auditoria da consulta e da exportação.
- **Heartbeat do coletor e alerta de lacuna** (#35): cada instância do coletor registra sinal a cada 30 segundos (independente da coleta em andamento). O painel mostra "coletor ativo" ou "sem sinal" e, por fonte, se a coleta está em dia, pede atenção (mais de 24 h) ou tem lacuna crítica (metade da retenção da origem: 7 dias no Entra ID sem P1/P2, cerca de 6 meses no Google).
- **Histórico completo do conector e teste de acesso** (#37): página por conector com todas as coletas paginadas e contagens por estado; botão "Testar acesso" que só obtém o token e faz uma leitura mínima, sem gravar contas nem eventos, para validar o consentimento. O texto do erro aparece só para Admin.
- **Testes de rota** (#36): testes de integração de todas as rotas de escrita e da exportação contra PostgreSQL real, com sessão simulada (Admin, Leitor, outra organização), origem inválida, Sec-Fetch-Site, corpo inválido ou grande demais e conflitos.
- **Arquitetura documentada** (#39): diagrama de sequência de uma coleta e diagrama de onde fica cada segredo em relação às fronteiras de confiança.

### Corrigido
- **Datas geradas pelo banco lidas com o fuso errado** quando o servidor PostgreSQL não usa UTC como padrão: o adapter do Prisma descarta o offset do `timestamptz`, então `now()` (heartbeat, início de coleta, data da auditoria) voltava deslocado. A conexão agora fixa `TimeZone=UTC`, com teste de regressão. Azure e a imagem oficial do Docker já usam UTC, por isso o problema só aparecia em servidores configurados com outro fuso.

### Segurança
- Ameaças T31 a T33 no modelo STRIDE (heartbeat global, filtros da timeline e abuso do teste de acesso).
- Tabela `coletor_instancia` com RLS FORCE: a aplicação só lê; escrita só pela função `coletor_heartbeat` (SECURITY DEFINER, sem EXECUTE para PUBLIC), com no máximo 50 instâncias.
- **Revisão de segurança independente antes da publicação**, com tudo corrigido: o teste de acesso não altera mais o estado nem o último erro do conector (não esconde a falha de uma coleta real) e uma falha no teste é auditada como `CONECTOR_TESTADO`; a busca "sobre a pessoa" só casa alvo do tipo usuário, no mesmo conector da conta e por igualdade (o alvo de usuário passa a ser gravado em minúsculas, com índice parcial), para que um grupo com nome igual ao e-mail dela ou o mesmo UPN em outro tenant não entrem na timeline dela; cursor da paginação e datas impossíveis (ex.: 31/02) são recusados em vez de quebrar a página; fuso UTC também definido nas roles do banco, para conexões por PgBouncer.

## [0.1.0] — 2026-12-30 — Fase 1a: identidade e atividade

### Adicionado
- **Conector Microsoft (Entra ID e M365):** token por certificado (client assertion PS256, sem client secret) e coleta pelo Graph de usuários, convidados, grupos e membros, roles do diretório (ativas e elegíveis no PIM), registro de MFA (incluindo métodos resistentes a phishing), licenças, logins e auditoria do diretório. Partes que dependem de licença P1/P2 viram aviso, sem derrubar a coleta.
- **Conector Google Workspace:** service account com delegação em todo o domínio e só escopos `.readonly`; usuários, 2SV, grupos, roles de administrador e atividade de login e do console.
- **Identity 360:** pessoa unificada por matrícula e, sem ela, por e-mail (conflito entre as duas suspende o vínculo e vira constatação); vínculo manual fixado pelo ADMIN; situação da pessoa calculada pelas contas; contas que somem da fonte ficam marcadas como removidas.
- **Timeline** normalizada em OCSF, em tabela particionada por mês (partições criadas sob demanda pela função `evento_garantir_particao`), com filtros, exportação CSV/JSON, retenção configurável (LGPD), aplicada a cada coleta e de hora em hora para todas as organizações, e leitura restrita por RLS a ADMIN ou leitor autorizado. Consultas e exportações vão para a auditoria encadeada.
- **Postura de identidade** com 12 regras e referência de mercado: admin sem MFA, admin sem MFA resistente a phishing, Global Admins abaixo de 2 ou acima de 8, role permanente com PIM disponível, autenticação legada, conta inativa, convidado antigo, convidado privilegiado, conta órfã entre fontes, conflito de unificação e licença em conta desabilitada. Constatações são reabertas ou resolvidas a cada coleta.
- **Coletor** em processo separado (`npm run coletor`, estágio `coletor` no Dockerfile e perfil no docker-compose), com fila em tabela própria (`FOR UPDATE SKIP LOCKED`), no máximo uma coleta ativa por conector e retomada de coletas presas.
- **Telas:** visão geral, pessoas, Pessoa 360, postura, conectores (cadastro, consentimento, coleta sob demanda, histórico e remoção) e configurações de privacidade.
- **Permissões documentadas** em `docs/permissions.md` (Graph e escopos do Google), com motivo e como revogar.
- **Testes:** conectores com APIs falsas passando pela política somente leitura real, asserções assinadas dos tokens, unificação, regras de postura e exportação; contra PostgreSQL real, coleta de ponta a ponta, conta órfã entre Entra e Google, timeline invisível para leitor sem permissão, isolamento e escrita cruzada entre organizações, fila e retenção. Novos casos no gate de escrita bloqueada.

### Segurança
- **Revisão de segurança independente antes da publicação**, com tudo corrigido: remoção de conector apaga os eventos por função do banco que exige ADMIN (a aplicação continua sem DELETE em `evento`); retenção e contagem de logins legados não dependem mais da permissão de quem pediu a coleta; coleta reassumida não grava por cima (lock por conector e tentativa conferida); conflito de matrícula não une pessoas; exportação só a partir do próprio site; chaves dos tenants só no `.env.coletor`; proteção de fórmula no CSV ampliada; funções novas sem EXECUTE para PUBLIC.
- Ameaças T22 a T30 no modelo STRIDE; decisões registradas: coletores sem SDKs (cliente HTTP próprio driblaria a allowlist) e fila própria em vez de pg-boss (exigiria `CREATE` para a role da aplicação). Nova exceção E6 (chave da service account do Google no Key Vault até a federação de identidade).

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
