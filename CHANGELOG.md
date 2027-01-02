# Changelog

Todas as mudanças relevantes deste projeto ficam registradas aqui.

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o projeto usa [Versionamento Semântico](https://semver.org/lang/pt-BR/).

## [Não lançado]

## [0.4.0-alpha.1] - 2027-01-02 — postura de configuração do Microsoft 365 e do Google Workspace (Fase 1d)

### Adicionado
- **Postura de configuração (M7), pelos baselines CISA SCuBA:** além das contas, o GovernorWeb passa a avaliar como o tenant está configurado. São 23 regras, cada uma com a referência do baseline e a recomendação:
  - **Microsoft 365 / Entra ID (15):** autenticação legada não bloqueada (MS.AAD.1.1), MFA não exigido para todos (3.2), MFA resistente a phishing não exigido (3.1) e não exigido para Global Admin (3.6), SMS/voz/e-mail habilitados (3.5v2), migração de métodos incompleta (3.4), fluxo de código de dispositivo liberado (3.9), risco alto de usuário e de login não bloqueados (MS.AAD.2), usuários registrando apps (5.1) e consentindo (5.2), sem fluxo de consentimento do administrador (5.3), donos de grupo consentindo (5.4), senha que expira (6.1), convidado com acesso de membro (8.1) e todos podendo convidar (8.2).
  - **Google Workspace (8):** 2SV não imposta (GWS.COMMONCONTROLS.1.1, avaliada por OU e grupo), 2SV sem chave de segurança ou passkey, confiança no dispositivo (1.5), sessão longa, senha fraca, recuperação de conta de super administrador, apps menos seguros e apps de terceiros não configurados com acesso aos dados.
- Coleta da configuração: no Microsoft, padrões de segurança, acesso condicional, política de autorização, fluxo de consentimento, métodos de autenticação e domínios; no Google, a Cloud Identity Policy API com token e escopo próprios. Cada parte é independente: a que falhar não derruba as outras nem a coleta de identidade.
- Tabela `configuracao_tenant` (retrato da última coleta por conector) com RLS (FORCE).
- Tela de postura com um placar SCuBA por tenant (conformes, não avaliadas e constatações por severidade) e as constatações de configuração junto das de identidade, com filtro por regra.
- Permissões novas, todas de leitura e documentadas em `docs/permissions.md`: `Policy.Read.All` e `Domain.Read.All` no Graph; `cloud-identity.policies.readonly` no Google (exige super administrador e a Cloud Identity API ativada no projeto).

### Segurança
- Regra sem dado (permissão retirada, licença faltando, admin que não é super administrador) fica **não avaliada**, nunca conforme, e a constatação aberta daquela regra não é dada como resolvida. Sem ler o acesso condicional, MFA básico e legado só contam como cumpridos com os padrões de segurança ligados.
- Só política ativa, para todos os usuários e todos os apps, cumpre; modo relatório aparece como "em preparação". No Google, a política do administrador prevalece sobre a padrão do sistema no mesmo alvo, e uma OU filha que desliga a 2SV gera constatação própria.
- O retrato não identifica ninguém: das exclusões do acesso condicional guarda só a contagem; do Google, só os tipos usados e valores simples, com identificadores validados e texto truncado; limite de 1 MB por conector no banco.
- Ameaça T48 no modelo de ameaças. Todo o desenvolvimento e os testes usam só tenants fictícios; a validação em tenant de laboratório fica para a issue #33.

## [0.3.0-alpha.5] - 2027-01-01 — integrações de saída (Fase 1c)

### Adicionado
- **Integrações de saída (M14):** além do webhook, os alertas de detecção e de mudança saem por **e-mail** (SMTP com TLS obrigatório), **Microsoft Sentinel** (tabela `GovernorWebAlertas_CL` pela Logs Ingestion API, com a identidade gerenciada do coletor), **syslog em CEF sobre TLS** (RFC 5424/5425, porta 6514), **Jira Cloud** (chamado) e **ServiceNow** (incidente). Canais combináveis, cada um ligado pela própria variável. Documentação em `docs/alertas.md`.
- Severidade mínima por canal (`GW_ALERTA_<CANAL>_SEVERIDADE_MINIMA`), com a geral como padrão: por exemplo, Sentinel a partir de média e Jira só crítica.
- Uma linha da fila por canal, com tentativas, orçamento e estado próprios: um destino fora do ar não segura os outros. Canal desligado deixa as linhas paradas, sem acordar a entrega.
- Nos chamados, antes de abrir, o GovernorWeb procura o do mesmo alerta (rótulo `gw-alerta-<id>` no Jira, `correlation_id` no ServiceNow): a nova tentativa depois de uma queda não abre chamado em dobro.
- Tela de Configurações com o estado de cada canal (enviados, aguardando, desistidos, último envio e último erro).
- Bicep: parâmetros de cada canal; senha SMTP, token do Jira e senha do ServiceNow no Key Vault, só com o canal ligado; módulo opcional do Sentinel (`GW_ALERTA_SENTINEL=1`) com tabela, DCE, DCR e o papel *Monitoring Metrics Publisher* só na DCR, inclusive num workspace de outro resource group.
- Demonstração com quatro canais e print novo da tela de Configurações.

### Segurança
- Conteúdo sem dado pessoal em todos os canais (categoria, severidade, id e link), com teste.
- Cliente HTTP comum das saídas preso à origem configurada (recusa caminho fora dela), sem seguir redirecionamento, limite de 10 s e resposta descartada (ou limitada a 64 KB na consulta dos chamados). Nenhum conteúdo de resposta é gravado: só um motivo curto.
- Sentinel só com endpoint `*.ingest.monitor.azure.com` e id imutável da DCR; sem chave de workspace nem segredo; token renovado se recusado.
- SMTP e syslog só com TLS 1.2+ e certificado conferido (sem TLS só em localhost fora de produção, e sem autenticação); e-mail em texto puro, sem anexo nem leitura de arquivo ou URL, endereços validados sem quebra de linha; erro SMTP gravado só como código.
- JQL montada só com a chave do projeto e o id do alerta validados; escape de cabeçalho e de extensão no CEF.
- Verificador de infra, regra 10: credencial do coletor só por referência ao Key Vault, nunca como valor no template (3 mutações novas, 58 no total). Parâmetros seguros das saídas entram na lista que a web nunca pode receber.
- `nodemailer` 11 (a linha 7, que o `next-auth` v4 declara como dependência opcional, tem vulnerabilidades altas conhecidas): `overrides` no `package.json` faz o `next-auth` usar a mesma versão. O provedor de e-mail do `next-auth` não é usado (login só por OIDC).
- ESLint proíbe `node:tls`, `node:http2`, `nodemailer` e conexão TCP crua (`node:net`, exceto `isIP`) no código de coleta, fora dos clientes de saída. Exceção E9 ampliada; ameaça T47 no modelo de ameaças; permissões dos destinos em `docs/permissions.md`.
- **Revisão de segurança independente antes da publicação**, sem achado de severidade alta, com os achados corrigidos e cobertos por teste:
  - syslog marcava como entregue um alerta recusado pelo receptor depois do handshake (TLS 1.3 com certificado de cliente exigido): agora só conta como entregue quando a conexão fecha sem erro;
  - um destino fora do ar custava o orçamento inteiro em cada organização, e Jira e ServiceNow nem paravam no tempo esgotado (o motivo vinha prefixado): agora há disjuntor por canal valendo para toda a rodada, sinal estruturado de tempo esgotado e orçamento total de 60 s por rodada, também na entrega logo depois da coleta;
  - a regra 10 do verificador não via segredo do Container App com valor em vez de `keyVaultUrl`, nome de variável montado por `format()`, `value` antes de `name` nem a URL do webhook literal: agora vê (5 mutações novas, 63 no total);
  - tempos limite de syslog e SMTP eram de inatividade: agora são absolutos;
  - pendência de canal desligado ficava parada para sempre e, religado o canal, saía com dias de atraso: agora expira em 24 h e a tela mostra as paradas;
  - o token do Sentinel ignorava o vencimento informado pela plataforma: agora respeita, com margem;
  - no ServiceNow, o grupo pelo nome usava `sysparm_input_display_value`, que muda a leitura de urgência e impacto: agora o grupo é resolvido uma vez para o `sys_id`;
  - SNI com IP no SMTP: agora só com nome;
  - limites da deduplicação de chamados (índice do Jira, ACL de leitura no ServiceNow) e do syslog (sem mTLS, sem BOM) documentados.

### Mudado
- `alerta_saida` ganhou a coluna `canal` (os alertas já na fila ficam como webhook) e o índice único passou a incluir o canal; `alerta_organizacoes_pendentes(canais)` recebe os canais que o coletor entrega.

## [0.3.0-alpha.4] - 2027-01-01 — revisões de acesso na ponte com o GRCWeb

### Adicionado
- `GET /api/v1/revisoes`: revisões de acesso encerradas da organização do token (últimos 730 dias, até 100), só com agregados: escopo, datas, contagens de decisão e situação das revogações na coleta mais recente. Cada revisão leva o hash SHA-256 do próprio conteúdo, no mesmo esquema das métricas. O GRCWeb (v0.10.0) usa para guardar a revisão como evidência dos controles de revisão de acesso. Documentação em `docs/api-metricas.md`.

### Segurança
- Mesmo token só leitura, mesmo limite e mesma trilha da rota de métricas (`METRICAS_CONSULTADAS`, com `recurso: "revisoes"`). Nenhum login, nome de pessoa, role ou motivo sai pela rota (teste de banco confere). A organização vem só do token.

## [0.3.0-alpha.3] - 2026-12-31 — revisão de acesso (Fase 1c)

### Adicionado
- **Revisão de acesso (M5):** campanhas abertas por um ADMIN sobre contas privilegiadas, convidados, todas as contas de um conector ou contas habilitadas sem login há 90 dias, com prazo de até 180 dias. Documentação em `docs/revisao-acesso.md`.
- Ao abrir, o banco congela a foto de cada conta do escopo (fonte, login, tipo, situação, MFA, último login e roles privilegiadas): é a evidência, e não muda depois.
- Decisão **manter** ou **revogar** (com motivo) por item, até o encerramento. Encerrar torna tudo definitivo e marca o pendente como "sem decisão".
- Revogar é recomendação: a tela mostra, depois da coleta seguinte, se a revogação foi aplicada (conta removida ou desabilitada; no escopo de privilegiadas, sem as roles da foto) ou se o acesso ainda existe.
- Exportação da campanha em CSV para o auditor (LEITOR inclusive).
- Telas **Revisões** e **Revisão**, com filtro por decisão.
- Duas métricas novas no catálogo da ponte com o GRCWeb: `access.days_since_last_review` (limiar `<= 180`; ISO 27001 A.5.18, PCI DSS 7.2.4, CIS 5.1) e `access.revocations_not_applied` (limiar `= 0`; CIS 6.2). O catálogo vai a 20 métricas, na mesma versão (só acréscimo).
- Demonstração com uma revisão de convidados encerrada e a semestral de contas privilegiadas em andamento. Prints novos (20 e 21) e os demais refeitos com o menu novo.

### Segurança
- A web não insere campanha nem itens: abrir e encerrar só pelas funções `revisao_abrir` e `revisao_encerrar` (SECURITY DEFINER, conferem ADMIN). A web só altera as colunas da decisão (grant por coluna).
- **Ninguém revisa o próprio acesso:** o trigger recusa a decisão quando o e-mail do operador é o login ou o e-mail da conta, ou de outra conta da mesma pessoa. Decisão em nome próprio, com data carimbada pelo banco, e só com a campanha aberta.
- RLS (FORCE) nas tabelas novas; o coletor não tem privilégio nelas.
- Abertura, decisão, encerramento e exportação na trilha (`REVISAO_ABERTA`, `REVISAO_DECIDIDA`, `REVISAO_ENCERRADA`, `EXPORTACAO_GERADA`); o texto do motivo não vai para a trilha.
- Ameaça T46 no modelo de ameaças.
- **Revisão de segurança independente antes da publicação.** Não achou nada de severidade alta: decidir em nome de outro, alterar a foto, mexer em campanha encerrada, IDOR, CSRF e injeção de fórmula resistiram. Os achados foram corrigidos:
  - O ADMIN conseguia aprovar o próprio acesso tirando o vínculo de pessoa da conta dele e pondo de volta, ou vinculando depois uma conta que estava sem pessoa na foto. Agora o trigger reconhece o operador pela identidade forte (oid do Entra, sub do Google) e pelo e-mail normalizado (espaços, maiúsculas e NFKC), e confere a pessoa pelo vínculo atual e pelo da foto. A web só muda o vínculo como ADMIN (policy restritiva no banco).
  - Escopo de role com mais de 200 caracteres (comum no Azure RBAC) era cortado na foto e a revogação aparecia como aplicada com o acesso ainda lá. Agora a foto guarda id e escopo inteiros; acima de 30 roles, marca que cortou e só dá por aplicada sem nenhuma role privilegiada. Uma conta com muitas roles longas não impede mais a abertura da campanha.
  - A métrica de periodicidade zerava ao abrir e encerrar uma campanha vazia. Agora só conta campanha abrangente sem item "sem decisão".
  - A métrica de revogações contava decisões superadas e dava por aplicada a conta de um conector removido. Agora vale a decisão mais recente por conta, e conta sem coleta deixa a métrica indeterminada.
  - Uma decisão que chegava durante o encerramento podia mudar depois dele. Agora o encerramento trava os itens.
  - O motivo da decisão ganha o SHA-256 na trilha, para conferir que não foi trocado no banco.
  - Removidas três policies redundantes da dona.

## [0.3.0-alpha.2] - 2026-12-31 — mudanças entre coletas e alertas por webhook (Fase 1c)

### Adicionado
- **Mudanças entre coletas (drift, M8):** a cada coleta, o coletor compara o snapshot novo com o anterior do mesmo conector, dentro da transação da coleta, e registra role privilegiada concedida ou removida, MFA removido, conta reativada, conta criada e credencial nova em aplicativo. A primeira coleta é a linha de base. Documentação em `docs/mudancas.md`.
- Cuidados contra falso alarme: MFA só comparado quando conhecido nos dois lados, coleta sem nenhuma role não vira remoção em massa, ativação do PIM (com a elegibilidade mantida) não é concessão, e no máximo 1000 mudanças por coleta, priorizadas por severidade.
- **Tela de Mudanças** com filtro por tipo e período (7, 30 ou 90 dias), card na Pessoa 360 e na visão geral.
- **Alertas por webhook (M14):** detecções e mudanças com severidade igual ou maior que a mínima (padrão ALTA) vão para um endereço HTTPS do cliente (Teams, Slack, n8n, receptor próprio). Fila na mesma transação da coleta (outbox), envio depois do commit, novas tentativas em 5, 10, 20 e 40 minutos e até 5 tentativas. Situação da fila em Configurações. Documentação em `docs/alertas.md`, com o código para conferir a assinatura no receptor.
- Métrica nova no catálogo da ponte com o GRCWeb: `identity.privileged_role_grants_30d` (ISO 27001 A.8.2, CIS 5.4, PCI DSS 7.2.2). O catálogo vai a 18 métricas, na mesma versão (só acréscimo).
- Bicep: segredos opcionais `gw-alerta-webhook-url` e `gw-alerta-webhook-segredo` no Key Vault, só para o coletor; `GW_URL_PUBLICA` preenchida com o FQDN da web. Seção 7 em `docs/implantacao-azure.md`.
- Demonstração com uma segunda coleta do Entra (role concedida, MFA removido, conta reativada, credencial nova e role removida) e a fila de alertas. Print novo (19) e os demais refeitos com o menu novo.

### Corrigido
- O registro das detecções devolvia só uma quando o mesmo evento disparava duas regras (o login que fecha a força bruta e também é viagem impossível). Agora devolve as duas, e as duas viram alerta.

### Segurança
- Corpo do alerta sem dado pessoal: categoria, severidade e link para a tela, onde valem login, MFA e permissão de timeline. Login, nome, IP e país nunca saem.
- URL e segredo do webhook só no ambiente do coletor (Key Vault no Azure), validados na partida (`https://`, sem credencial na URL, segredo com 32 caracteres ou mais). No log de partida vai só o host. O verificador de infra recusa o template que entregue esses segredos à web (2 mutações novas, 55 no total).
- Cliente HTTP próprio dos alertas: destino fixo, só POST, sem seguir redirecionamento, limite de 10 segundos, corpo da resposta descartado. Assinatura HMAC-SHA256 de `timestamp.corpo`. Exceção E9 registrada (o webhook não é tenant monitorado; os tenants continuam só leitura).
- Tabelas `mudanca` e `alerta_saida` com RLS (FORCE): o coletor só insere mudanças (com o id gerado por ele, grant por coluna) e não as lê; a web só lê; ninguém altera uma mudança. A retenção da timeline apaga as mudanças antigas e os alertas somem com 90 dias.
- ESLint proíbe `fetch` direto em `src/lib/alertas`, `src/lib/drift` e `src/lib/deteccao`.
- Ameaça T45 no modelo de ameaças.
- **Revisão de segurança independente antes da publicação.** Não achou nada de severidade alta: RLS, grants, retenção, HMAC e o corpo sem dado pessoal resistiram às tentativas de abuso nas três roles. Os achados foram corrigidos:
  - O alerta só saía, e só era retentado, no fim de outra coleta bem-sucedida da organização. Uma coleta que passasse a falhar (credencial revogada pelo atacante) deixava o alerta parado. Agora o coletor entrega a cada minuto, independente de coleta, com uma função do banco que só devolve os ids das organizações com pendência.
  - Atribuição ativa permanente dada a quem já era elegível passava como ativação do PIM. Agora o conector do Entra lê quais atribuições são ativações (`roleAssignmentScheduleInstances`, mesma permissão) e só essas são ignoradas.
  - Uma fonte de roles que falhava (elegíveis do PIM, atribuições do Google) gerava remoções em massa e, na volta, concessões de severidade alta em massa. Agora o conector informa o que não leu, a gravação mantém as roles dessa fonte e o drift não as compara. O Super Admin do Google passou a ser a mesma role pelo id ou pelo `isAdmin`.
  - As roles do DevOps herdadas de grupo do Entra viravam "removida" a cada coleta e nunca "concedida". Agora são comparadas antes e depois da derivação.
  - O primeiro tipo de aplicativo lido marcava todas as credenciais como novas. Agora é linha de base daquele tipo.
  - Detalhes com caracteres de vários bytes podiam passar do limite do banco e travar o conector. Agora são encolhidos antes de gravar, e a chave da mudança usa o hash da referência.
  - Dois coletores podiam enviar o mesmo alerta. Agora a entrega reivindica com `FOR UPDATE SKIP LOCKED` e reserva; a garantia documentada é "pelo menos uma vez", com o id para deduplicar.
  - Um receptor que não respondia segurava o laço do coletor por minutos. Agora há orçamento de 30 segundos por rodada, parada no primeiro tempo esgotado e os mais graves saem primeiro.
  - Limite documentado: um webhook por implantação, para todas as organizações.

## [0.3.0-alpha.1] - 2026-12-31 — detecções de ameaça e score de risco (Fase 1c)

### Adicionado
- **Detecções de ameaça de identidade** (M12): cinco regras declarativas no estilo Sigma, com técnica do MITRE ATT&CK e recomendação. São elas: viagem impossível (T1078), senhas erradas seguidas de sucesso (T1110), rajada de MFA negado (T1621), role privilegiada atribuída no Entra ou no Google (T1098.003; crítica para Global Administrator) e consentimento de aplicativo com permissão alta (T1528). Documentação em `docs/deteccoes.md`.
- As regras rodam no coletor sobre os eventos que a coleta acabou de ler, em memória: o coletor continua sem leitura da timeline. Para a viagem impossível entre coletas, ele guarda só o último login com sucesso de cada conta (horário e país).
- Chave estável por detecção (conector + id do evento) e supressão por regra, conta e janela: coletas sobrepostas não duplicam.
- O conector Microsoft passa a trazer, da auditoria do diretório, a role atribuída (template, nome e se é privilegiada) e as permissões de um consentimento. O alvo principal agora é a conta, e não a role. No Google, o alvo das ações do console vem do parâmetro `USER_EMAIL`. Nenhuma permissão nova de API.
- **Tela de Detecções** com filtros por estado, regra e severidade, evidência legível e as regras ativas. **Triagem por ADMIN** (reconhecer, falso positivo com motivo, reabrir), registrada na trilha (`DETECCAO_TRIADA`).
- **Score de risco por pessoa**, de 0 a 100 e explicável: privilégio (até 30), constatações abertas (até 30), detecções dos últimos 30 dias (até 40) e agravante de 10 para conta privilegiada com detecção. Aparece na Pessoa 360, como coluna e ordenação na lista de pessoas e na visão geral (pessoas em risco alto).
- Três métricas novas no catálogo da ponte com o GRCWeb: `threats.detections_untriaged_24h` (limiar `= 0`; ISO 27001 A.5.25, PCI DSS 10.4.3, CIS 8.11), `threats.high_severity_detections_30d` e `identity.high_risk_people`. O catálogo vai a 17 métricas, na mesma versão (só acréscimo).
- Demonstração com um ataque fictício: senha descoberta a partir de Lisboa com viagem impossível, rajada de MFA, role atribuída e consentimento de aplicativo. Prints novos (17 e 18) e os demais refeitos com o menu novo.

### Segurança
- Tabela `deteccao` com RLS (FORCE) e policy por role:
  - o coletor só insere, sempre ABERTA, e lê só as colunas da supressão, sem evidência nem triagem;
  - a web lê com a permissão de timeline e altera só as colunas de triagem (grant por coluna), como ADMIN e em nome próprio. Um trigger confere o operador e carimba a data.
- Evidência das detecções (país, IP, horários) com a mesma regra da timeline (LGPD). Cada consulta à lista vai para a trilha (`DETECCOES_CONSULTADAS`). O score e as métricas usam funções do banco que devolvem só contagens.
- A retenção da timeline também apaga as detecções e o último login antigos.
- A evidência é limitada a 3000 bytes antes de gravar: texto externo grande ou com caracteres de vários bytes não derruba a transação da coleta.
- Ameaça T44 no modelo de ameaças.
- **Revisão de segurança independente antes da publicação.** Não achou nada de severidade alta: RLS, grants, trigger e rota de triagem resistiram às tentativas de abuso nas três roles. Os achados foram corrigidos:
  - Permissões de um consentimento eram cortadas em 1000 caracteres antes da comparação, e um escopo alto no fim de um grant grande escapava. Agora o coletor avalia o texto inteiro, só o lado novo da mudança, e grava `permissoesAltas`. A regra passou a cobrir também a concessão delegada via API e a permissão de aplicação.
  - A ativação de role elegível, que o PIM replica no diretório como "Add member to role", dispararia `NOVO_ADMIN` a cada uso. O coletor agora guarda o app iniciador e a regra exclui o MS-PIM.
  - Na força bruta, vários ciclos dentro da mesma janela davam várias detecções na mesma coleta. Agora é uma por janela, como na contagem.
  - "Maior risco primeiro" só considerava as primeiras 20 mil pessoas por nome. Agora ordena a partir de quem tem algum fator de risco e completa com o restante em ordem alfabética, paginado no banco.
  - A triagem por ADMIN rebaixado no meio da sessão respondia 500. Agora é recusada sem erro interno.
  - O coletor lia o histórico inteiro das detecções (só metadados). Agora vê só os últimos 31 dias, o que a supressão precisa.
  - O último login passou a ser gravado em lote, e não uma instrução por conta.
  - A FK de `triada_por` não apaga mais em cascata.
  - Limite conhecido documentado: uma janela com mais de cerca de 200 mil logins faz a coleta falhar.

## [0.2.0-alpha.9] - 2026-12-31 — role própria do coletor e testemunha da âncora

### Adicionado
- **Role própria do coletor no banco** (`governorweb_coletor`, issue #52, ameaça T43). A web (`governorweb_app`) continua lendo os dados coletados, mas não grava mais pessoas, contas, grupos, papéis, licenças, aplicativos, credenciais, devices, eventos nem constatações; só fixa o vínculo conta → pessoa (grant por coluna), enfileira coletas sem poder encerrá-las e não executa as funções do coletor (fila, agendamento, retenção, heartbeat, partição de eventos, logins legados, cabeças e registro da âncora). O coletor ganha só o que usa: não lê operador, MFA, sessões, eventos de segurança, tokens nem a tabela de âncoras, não altera membros, autorizações, retenção nem a trilha, e no conector só atualiza o estado da última coleta.
- O coletor confere a role na partida e recusa subir com outra (mensagem no log com o motivo).
- **Testemunha da âncora na web**: o cartão *Integridade da trilha de auditoria* ganhou uma conferência que não passa pelo coletor. A web lista as âncoras da organização direto do Blob, com a própria identidade e só leitura, recalcula a cadeia em Node a partir dos registros brutos e mostra se confere, com o motivo quando não confere. Cache de 10 minutos por organização.
- Bicep: segredo `database-url-coletor` (role do coletor) lido só pela identidade do coletor; `GW_PG_COLETOR_SENHA` obrigatória com coletor e diferente da senha da web; a web ganha *Storage Blob Data Reader* só no container da âncora e recebe `GW_ANCORA_BLOB_URL` e o client ID da própria identidade. Guia de atualização a partir da alpha.8 em `docs/implantacao-azure.md`.

### Segurança
- `infra/db/00-roles.sql` cria a role do coletor com os mesmos atributos da web (sem superusuário, sem BYPASSRLS, sem herança); sem senha, a role fica sem login (variante Web App, sem coletor). A migração falha antes de mudar qualquer coisa se a role não existir.
- `implantar.sh` remove a leitura antiga que o coletor tinha da `database-url` da web.
- `verificar-infra.mjs`: regra 9 (cada processo só alcança e referencia a própria conexão de banco, e cada segredo monta a role certa) e regra 8 revista (no armazenamento, só o Contributor do coletor e o Reader da web, ambos no container; a web recebe só a URL, nunca a configuração de gravação nem a identidade do coletor). O verificador agora expande variáveis de `for` do Bicep.
- Testes de banco da matriz de privilégios nas duas direções, no catálogo e com tentativas reais (`papeis.db.test.ts`), e os testes do coletor passaram a rodar com a role dele (`DATABASE_URL_COLETOR`).
- Residual (1) da exceção E1 encerrado.
- **Revisão de segurança independente antes da publicação**, com os achados corrigidos:
  - o CI não criava a role do coletor nem passava a conexão dele aos testes de banco (o workflow foi atualizado na mesma versão);
  - a web ainda conseguia gravar coleta "concluída" forjada e mexer no estado e na última coleta do conector (adiantar a última coleta abriria uma lacuna silenciosa na timeline): agora a web só enfileira, com as colunas do pedido, em nome próprio e como `MANUAL` (policy restritiva), e no conector só cadastra e agenda (grant por coluna); os padrões de estado e datas passaram do Prisma para o banco;
  - cada role inseria qualquer ação na trilha em nome de qualquer operador: agora há uma policy de inserção por role, o coletor só registra coleta e teste de conector, a web não registra essas ações, e as duas só em nome do operador do contexto;
  - a testemunha acusaria "não confere" no primeiro deploy, com o Blob ainda desligado: a web só recebe a URL junto com `GW_ANCORA_BLOB_ATIVA` (e o verificador confere);
  - a testemunha rodava dentro da renderização, sem prazo nem limite: agora tem prazo total de 8 s (o trabalho para no lote seguinte), teto de 50 mil blobs (acima disso é volume anormal) e de 500 mil registros (acima disso fica para o comando), uma conferência por organização de cada vez, e o cartão é renderizado à parte (`Suspense`), sem segurar a tela;
  - o verificador de infraestrutura aceitava nome de segredo montado por expressão (`concat`): agora exige o escopo exato da lista de cada processo; o `implantar.sh` confere também os acessos do coletor no fim e só remove o acesso antigo dele depois que a revisão nova subiu;
  - um deploy sem a senha do coletor tirava o login de um coletor existente: sem a variável, a role fica como está (senha vazia explícita desliga);
  - privilégios a menos no coletor: sem leitura de `organizacao` e da timeline (`evento`), e sem poder desfazer o vínculo manual conta → pessoa (`pessoa_fixada`);
  - `npm run auditoria:verificar` confere a role do coletor na partida (o comentário dizia que a role da web bastava).
- **Segunda revisão independente**, sobre as correções, também com os achados corrigidos:
  - a trilha usava lista de bloqueio para a web, e `'COLETA_CONCLUIDA '` (com espaço) ou em minúsculas passava, assim como autorização de tenant: agora cada role tem lista de permissão, a ação tem formato conferido no banco (`^[A-Z][A-Z_]*$`) e um teste confere o dono de cada ação de `ACOES_AUDITORIA`;
  - o verificador de infraestrutura conferia o formato do escopo, mas não cada item das listas de segredos: agora cada item precisa ser literal e do processo certo;
  - o coletor ainda conseguia trocar a pessoa de uma conta com vínculo fixado ou criar conta já fixada: trigger no banco recusa, e a unificação só grava contas não fixadas;
  - o banco passou a exigir ADMIN também para enfileirar coleta manual (a rota já exigia);
  - a URL da testemunha precisa estar exatamente dentro da condição `ancoraBlobAtiva` no template.
- **Terceira passada**, sobre as correções da segunda:
  - a lista de segredos ainda podia crescer por `union` com parâmetro de valor padrão: o verificador agora confere a lista pela estrutura (só `concat`, `if`, `createArray` e a condição; a lista da web tem de ser array literal), a conexão de cada segredo precisa começar pela role do processo, o nome do segredo precisa ser literal, e a guarda da testemunha olha o env expandido; 53 mutações no teste do verificador (20 novas nesta versão);
  - login, MFA e sessão saíram da lista de ações da trilha (vão para `evento_seguranca`), junto com `CONECTOR_ATUALIZADO`, que ninguém gravava.

## [0.2.0-alpha.8] - 2026-12-31 — ponte com o GRCWeb (antecipação da Fase 2)

### Adicionado
- **Catálogo versionado de métricas** `gw-metricas-v1` (M9): 14 métricas de identidade, aplicativos, devices, postura e operação, cada uma com unidade, direção, limiar sugerido e referências a ISO/IEC 27001:2022, PCI DSS v4.0.1, CIS Controls v8.1 e LGPD. As que vêm de constatação usam a mesma regra da tela de postura.
- **API só leitura** `GET /api/v1/metricas` e `GET /api/v1/metricas/catalogo`, autenticada por token de API da organização. Cada métrica traz valor, data do dado mais antigo usado, escopo (organização e conectores), detalhe agregado e hash SHA-256 do snapshot. Contrato em `docs/api-metricas.md`.
- **Tokens de API** em *Configurações → Integração com o GRCWeb*: criação por ADMIN com MFA (valor mostrado uma vez), validade de 30 a 365 dias, revogação, último uso e situação na lista.
- Na versão do roadmap, a v0.3 continua reservada à Fase 1c; por isso esta antecipação sai como pré-versão da 0.2.

### Segurança
- O banco guarda só o SHA-256 do token, e a role da aplicação não tem SELECT na coluna. Só ADMIN cria (em nome próprio) e revoga (definitivo, por trigger). A função `token_api_resolver` só aceita token não revogado, não vencido e cujo criador continua ADMIN da organização; a organização vem do token, nunca da requisição.
- Só agregados saem pela API: nenhum nome, e-mail ou identificador de pessoa (LGPD, minimização). Teste confere que a resposta não carrega dado de pessoa.
- No máximo 10 tokens ativos por organização, resposta 401 genérica, `Cache-Control: no-store` e cada consulta de métricas na trilha de auditoria (`METRICAS_CONSULTADAS`). Modelo de ameaças: T42.
- **Revisão de segurança independente antes da publicação**, com os achados corrigidos:
  - a tela de configurações quebrava para todos quando o criador de um token saía da organização;
  - token de quem perdeu o papel de ADMIN só ficava suspenso e voltava a valer se a pessoa voltasse: agora o banco revoga de vez (trigger em `membro`);
  - o limite era pelo prefixo, que quem ataca escolhe: agora há um orçamento global de tokens recusados antes do banco e limite de 30 consultas por hora por token resolvido, sem chaves ilimitadas em memória;
  - métricas de MFA davam zero (conforme) quando o MFA dos administradores era desconhecido ou não havia coleta: campo novo `indeterminado`, com a contagem de desconhecidos no detalhe;
  - percentuais arredondados para baixo, conectores desativados fora da cobertura, descrições de privilégio corrigidas (atribuição por grupo, PIM) e referências fracas retiradas do catálogo (CIS 5.4, PCI 8.6.3, CIS 8.2);
  - segunda passada: trocar o operador da linha de membro também revoga (com registro na trilha), o disjuntor global não conta pedidos malformados e lembra tokens válidos por 48 horas (ruído de scanner não derruba a integração), percentuais calculados em inteiros (sem erro de ponto flutuante) e contas do Azure DevOps fora dos "MFA desconhecido";
  - lock na criação de token, revogação simultânea responde 404, `Bearer` sem diferenciar maiúsculas, `error="invalid_token"`, teste que exige token em toda rota de `/api/v1` e comentário do contexto por token corrigido (a garantia de "só agregados" é do código, não de policy).

## [0.2.0-alpha.7] - 2026-12-31 — âncora externa da trilha de auditoria

### Adicionado
- **Âncora externa da cadeia de auditoria** (mitiga a exceção E1). A cada hora, o coletor exporta para fora do banco a cabeça da cadeia (sequência e hash, nunca o conteúdo) de cada organização:
  - linha JSON no log da plataforma (Log Analytics), em toda rodada (batimento);
  - blob `<organização>/<sequência>-<hash>.json` num container com imutabilidade por versão (WORM), gravado pela identidade gerenciada do coletor quando a cabeça muda, depois de conferir a continuidade;
  - arquivo JSONL local, para desenvolvimento.
- `npm run auditoria:verificar -- --ancoras <arquivo-ou-pasta>` ou `--blob`: recalcula a cadeia fora do banco e confere contra as âncoras guardadas fora. Detecta registro alterado, log reescrito com hashes recalculados, corte do fim, âncora sobrescrita e ancoragem parada. No Azure, roda dentro do coletor (`az containerapp exec`).
- Tela **Configurações**: cartão *Integridade da trilha de auditoria*, com registros na cadeia, última âncora externa, destinos e aviso quando há registros sem âncora há mais de 3 horas.
- Bicep: conta de armazenamento só para a âncora (sem chave compartilhada, sem acesso público, endpoint privado, imutabilidade por versão, retenção de 365 dias por padrão, versionamento, diagnóstico e trava contra exclusão), com *Storage Blob Data Contributor* só no container e só para a identidade do coletor, e cinco alertas no Azure Monitor (batimento parado, organização sem batimento, divergência, operação inesperada no armazenamento e plano de controle, por e-mail com `GW_EMAIL_ALERTAS`). Guia do primeiro deploy e do bloqueio da política em `docs/implantacao-azure.md`.

### Segurança
- A tabela `auditoria_ancora` é append-only, com RLS (cada organização lê só as próprias) e gravada só pela função `auditoria_ancora_registrar`, que confere que a cabeça informada existe de verdade na cadeia. Ela só alimenta a tela. A função que lista as cabeças não ganhou policy nova da dona no log: percorre as organizações e lê pela mesma policy da aplicação.
- Testes de banco reproduzem os ataques da role dona: reescrever um registro e recalcular todos os hashes, alterar o conteúdo sem mexer no hash e trocar as funções de conferência, e cortar o fim do log. O recálculo fora do banco e as âncoras denunciam os três; o coletor para de ancorar e registra divergência.
- Cliente HTTP da âncora com host fixo validado (exceção E8, por desenho), ESLint proibindo `fetch` direto em `src/lib/ancora` e `src/lib/plataforma`, e `verificar-infra.mjs` com a regra 8 (conta, container e papel da âncora), coberta por 6 mutações novas no teste do verificador.
- O token da identidade gerenciada saiu do módulo do Google para `src/lib/plataforma/identidade-gerenciada.ts` (mesmo código e mesma validação de host da E7).
- **Revisão de segurança independente antes da publicação**, com os achados corrigidos:
  - o verificador confiava em funções do banco que a role dona pode trocar (um teste reproduziu o falso OK): agora a cadeia é recalculada em Node a partir das colunas brutas, com `search_path` só no `pg_catalog`, nomes qualificados e conferência de que `registro_auditoria` é tabela comum;
  - a ancoragem podia ser suprimida em silêncio (o coletor decidia pelo que o banco dizia): agora ele exporta todas as organizações a cada rodada, confere a continuidade contra a última âncora externa (carregada do Blob na partida) e escreve um batimento no log, com alerta no Azure Monitor quando ele para; a verificação acusa registros sem âncora há mais de 3 horas e organização sem âncora;
  - sobrescrever um blob com imutabilidade por versão cria versão nova: a leitura agora inclui todas as versões, usa a original e acusa sobrescrita ou exclusão; diagnóstico do Blob e alerta para operação inesperada no armazenamento;
  - o Blob só recebe âncoras depois do bloqueio da política (`GW_ANCORA_BLOB_ATIVA`), porque cada versão herda a política vigente quando é criada;
  - `auditoria_ancora_registrar` só na organização ativa, sem destino nulo e sem duplicar; a tela mostra "divergente" quando a cabeça fica antes da última âncora ou o hash nela mudou;
  - uma falha no Blob não suprime mais a cópia no log; falha ao ler a âncora existente não vira falso alarme de adulteração; token renovado em 401;
  - `verificar-infra.mjs`: papel conferido só pelo `roleDefinitionId`, identidade conferida pelo valor que o template de cima passa, e regras para retenção mínima, append protegido, rede, versionamento, trava, TLS, replicação, diagnóstico e alertas;
  - saídas distintas na verificação para falha de integridade (1), uso (2) e erro de execução (3).
- **Segunda revisão independente**, sobre as correções, também com os achados corrigidos:
  - a cabeça vinha de uma função do banco que a dona pode congelar: agora o coletor lê os registros até o fim e confere também o hash da própria sequência ancorada; organizações já ancoradas continuam sendo conferidas mesmo se a função deixar de listá-las; alerta por organização sem batimento;
  - só a âncora mais nova era usada, e uma âncora plantada com sequência maior vencia as legítimas: sequência e hash agora ficam no nome do blob, a listagem devolve todas as âncoras e tanto o coletor (na partida) quanto a verificação conferem todas contra a cadeia;
  - o segundo deploy reenviaria a política já bloqueada: `GW_ANCORA_POLITICA_BLOQUEADA` tira a política do deploy depois do bloqueio;
  - alerta do Activity Log para a política, a trava e a conta; batimento geral mesmo sem registros; mais 5 mutações no verificador de infraestrutura (33 no total).
- Riscos residuais registrados na exceção E1 (severidade de Média para Baixa), entre eles a role do banco compartilhada entre web e coletor.

## [0.2.0-alpha.6] - 2026-12-31 — coleta automática

### Adicionado
- **Coleta agendada por conector**: o ADMIN escolhe *A cada hora*, *A cada 6 horas*, *A cada 12 horas* ou *Diária* (ou deixa manual) na tela de conectores. O coletor confere a cada minuto o que venceu e põe na mesma fila das coletas manuais. A tela mostra a próxima coleta prevista e marca as coletas agendadas no histórico.
- Coletas agendadas saem em nome de quem salvou o agendamento, enquanto ele for ADMIN da organização. Se deixar de ser, o agendamento fica suspenso e a tela avisa; outro ADMIN assume salvando de novo.

### Segurança
- Intervalos fixos validados na API e no banco (CHECK). O intervalo conta também as coletas que falharam, para não martelar a fonte quando o acesso foi revogado, e nunca há duas coletas do mesmo conector na fila.
- Mudança de agendamento registrada na trilha de auditoria (`CONECTOR_AGENDAMENTO_ALTERADO`).
- Função `coleta_agendar_vencidas()` (SECURITY DEFINER, `search_path` fixo), com policy de leitura da dona restrita a conectores agendados. Modelo de ameaças: T41.
- Trigger no banco: só o próprio ADMIN grava um agendamento em seu nome, nem a aplicação com acesso direto ao banco atribui a coleta a outro operador.
- Conector com autorização revogada (T38) não recebe coleta agendada.
- Histórico de coletas com retenção de 180 dias (coletas encerradas), aplicada pelo coletor junto com a retenção da timeline.
- **Revisão de segurança independente antes da publicação**, com os achados corrigidos:
  - a conferência do que venceu varria o índice da organização inteira (10 s com 700 conectores e 700 mil coletas; agora milissegundos);
  - conectores com coleta parada na fila ocupavam o lote e deixavam outros, inclusive de outras organizações, sem coleta (agora ficam de fora, e vai primeiro quem está há mais tempo sem coleta);
  - a tela considerava ADMIN de outra organização ao dizer se o agendamento estava ativo;
  - coleta agendada já na fila rodava em nome de quem tinha deixado de ser ADMIN (agora encerra como suspensa, sem rodar nem auditar em nome dele);
  - a trilha de auditoria passa a trazer a origem e o id da coleta, e de quem o agendamento foi assumido;
  - limite de 20 alterações de agendamento a cada 10 minutos por ADMIN.

## [0.2.0-alpha.5] - 2026-12-31 — Azure DevOps completo

### Adicionado
- **Admin por grupo do Entra aninhado** (#43): quem é *Project Collection Administrator* ou *Project Administrator* por um grupo do Entra dentro desses grupos recebe o papel privilegiado na conta do DevOps ("pelo grupo do Entra X"). Usa os membros que o conector Microsoft do mesmo tenant já coletou (um nível) e é recalculado depois da coleta de qualquer um dos dois: quem sai do grupo perde o papel. A conta órfã de um admin por grupo passa a sair CRÍTICA.
- **Vínculo pelo objectId do Entra** (#43): conta do DevOps com origem `aad` segue a pessoa da conta do Entra com o mesmo `originId`, sem olhar o e-mail. Conta `msa` (Microsoft pessoal) não é unificada automaticamente; vínculos automáticos antigos dessas contas são desfeitos.
- **Log de auditoria do Azure DevOps na timeline** (#43): `auditservice.dev.azure.com` (só GET), normalizado em OCSF, ligado à conta pelo login e sujeito à mesma retenção da timeline. Opcional: sem *View audit log* ou com a auditoria desligada na organização, vira aviso e a coleta segue. Nova fonte `DEVOPS_AUDITORIA` nos filtros da timeline.

### Segurança
- Do log de auditoria entram só metadados; o campo `data` de cada entrada não é copiado e o mecanismo de autenticação fica só com o tipo (sem id de autorização).
- objectId que não existe no Entra coletado não cai para o e-mail: um convidado externo ou uma conta pessoal com e-mail igual ao de alguém da empresa não é ligada à pessoa errada.
- Teste de escrita bloqueada cobre criar e apagar *stream* de auditoria do DevOps.
- **Revisão de segurança independente antes da publicação**, com os achados corrigidos:
  - conta do DevOps com objectId apagado no Entra perdia a pessoa e a conta órfã crítica era dada como resolvida. Agora vale o e-mail até a primeira coleta do Microsoft e, depois, entra a constatação nova **Conta do Azure DevOps sem identidade no Entra**;
  - IP inválido, caractere de controle ou excesso de páginas na auditoria (opcional) derrubavam a coleta inteira do DevOps; agora viram aviso e o inventário é gravado;
  - grupo do Entra não lido deixava admin invisível sem aviso: constatação nova **Grupo do Entra em grupo de admin do DevOps sem membros lidos**;
  - nome de exibição usado como login ligava evento à conta errada;
  - acima de 100 grupos do Entra num grupo de admin a coleta parava (agora guarda 500 e avisa);
  - papéis derivados gravados em lotes.
- Modelo de ameaças: T40.

## [0.2.0-alpha.4] - 2026-12-31 — vários clientes na mesma instância

### Adicionado
- **Autorização de identificador externo pelo operador da plataforma** (#42): tabela `identificador_autorizado`, que só a role dona do banco escreve, e o script `npm run autorizar` (autorizar, listar e revogar, com registro na auditoria da organização). Guia na seção 3.1 do `docs/onboarding.md`.

### Segurança
- **T38 mitigado**: uma organização não cadastra mais o tenant, o domínio ou a organização do DevOps de outra na mesma instância.
  - Trigger no banco recusa conector sem autorização para aquela organização. Vale para qualquer role e também na troca de identificador, de organização ou de configuração.
  - A configuração que decide o ambiente lido também é conferida: no Google, o administrador delegado precisa ser do domínio autorizado; no Azure DevOps, o tenant do token precisa estar autorizado como MICROSOFT.
  - Índice único global em `(tipo, lower(identificador_externo))`.
  - A role da aplicação só lê as autorizações da própria organização e não escreve nenhuma.
  - A API devolve a mesma mensagem genérica (403) exista ou não o identificador em outra organização, sem 409 que confirme a existência, e audita a tentativa (`CONECTOR_RECUSADO`).
  - Coleta e teste de acesso conferem a autorização antes de pedir token e de novo na gravação, com o mesmo advisory lock da revogação: revogar interrompe as coletas, e os dados já coletados ficam.
  - O script do operador valida o formato por tipo com as mesmas regras da API.
- Migração cria a autorização dos conectores que já existem (para não interromper instalações em uso), lista essas autorizações para revisão e para com mensagem clara se o mesmo identificador estiver em duas organizações.
- **Revisão de segurança independente antes da publicação**, com os achados corrigidos:
  - configuração do conector (admin do Google, tenant do DevOps) fora do trigger;
  - autorização retroativa sem aviso ao operador;
  - tenant do DevOps sem autorização;
  - script aceitando formatos que nunca casam com o cadastro;
  - falha silenciosa ao auditar a recusa;
  - testes frágeis em banco reaproveitado;
  - janela entre a checagem e a gravação.
- **Risco residual registrado (T38):** no Google, a autorização é por domínio, mas a leitura cobre o cliente Workspace inteiro. A conferência do `customerDomain` fica para uma próxima versão.

## [0.2.0-alpha.3] - 2026-12-31 — Google sem chave

### Adicionado
- **Federação de identidade de carga de trabalho com o Google** (#21): no Azure, o coletor acessa o Workspace sem chave de service account. A identidade gerenciada do coletor obtém um token do Entra ID, o STS do Google troca por um token federado e a service account assina a asserção da delegação em todo o domínio com a chave gerenciada pelo próprio Google (`signJwt`). Com `GW_GOOGLE_WIF_AUDIENCE`, uma chave esquecida no ambiente é ignorada e o Bicep não grava chave do Google no Key Vault. A chave fica só como alternativa para rodar o coletor localmente.
- Guia passo a passo da federação (`docs/onboarding.md`, seção 2.4) e mensagens de erro que apontam o passo que falta (token do Entra, STS ou papel Token Creator).

### Segurança
- **Exceção E6 encerrada no código**: nenhuma chave do Google fora do Google no caminho de produção. A validação ponta a ponta (Azure + Google reais) **ainda está pendente** e será feita no teste de laboratório (#33).
- **Revisão de segurança independente antes da publicação**, com os achados corrigidos:
  - migração de chave para federação deixava a chave antiga viva no Key Vault: guia "Migrando de chave" e aviso no `implantar.sh`;
  - o guia passou a exigir a *attribute condition* do pool (com `sub` e `tid`), trazer o comando para atribuir a identidade gerenciada ao app do Entra e recomendar papel customizado só com `iam.serviceAccounts.signJwt`;
  - escopos do `signJwt` validados pela lista exata do GovernorWeb (sem repetição), emissor amarrado à service account do caminho e asserção ancorada no relógio;
  - troca no STS só com os parâmetros documentados;
  - federação pela metade falha no deploy;
  - verificador de infra falha se a chave do Google chegar ao coletor com federação configurada.
- **`signJwt` validado na allowlist** (T39): só passa uma asserção de delegação (emissor service account, audiência do endpoint de token, escopos `admin.*.readonly`, até 1 hora, sem campos extras nem `delegates`). `generateAccessToken`, `signBlob` e outros métodos do IAM Credentials continuam bloqueados; o STS só no `POST /v1/token`.
- Pedido de token à identidade gerenciada restrito ao endpoint local da plataforma, com host conferido (exceção E7, por desenho).

## [0.2.0-alpha.2] - 2026-12-31 — coletor no Azure e Azure DevOps

### Adicionado
- **Conector Azure DevOps** (#20): usuários com nível de acesso, situação da licença e último acesso; grupos de segurança do próprio DevOps com membros diretos; *Project Collection Administrators* e *Project Administrators* como roles privilegiadas. Usa o mesmo app multi-tenant e certificado do conector Microsoft (sem PAT). As contas são unificadas com a pessoa do Entra ID, então a regra de **conta órfã** aponta quem segue ativo no DevOps depois de desativado no Entra (crítica se for admin da coleção), e a de **conta inativa** pega licença parada há mais de 90 dias.
- **Coletor no Azure** (#22): Container App próprio, sem ingress, com identidade gerenciada separada da web, uma réplica e saída pelo NAT Gateway. Credenciais dos tenants (`GW_MS_*`, `GW_GOOGLE_*`) gravadas no Key Vault por parâmetros seguros e opcionais.
- Imagem do coletor construída e varrida pelo Trivy no CI.

### Segurança
- **Acesso ao Key Vault por segredo** (T30): a web e o coletor recebem *Key Vault Secrets User* só nos segredos de cada um, nunca no cofre inteiro. O script de implantação remove a atribuição antiga no cofre inteiro em ambientes já criados (o deploy incremental não apagaria).
- **Verificação da infra no CI**: `scripts/verificar-infra.mjs` compila os templates e falha se alguma identidade ler o cofre inteiro, se a web referenciar um segredo `gw-*`, se o coletor receber segredo do login do painel, se o coletor tiver ingress ou se web e coletor dividirem a identidade.
- Conector DevOps: leitura de grupos obrigatória (uma falha de permissão aborta a coleta em vez de apagar grupos e admins já salvos); resposta 203 do DevOps (página de login) tratada como permissão negada; nome da organização validado sem regex sujeita a ReDoS; casos novos no teste de escrita bloqueada (T37).
- **Revisão de segurança independente antes da publicação**, com os achados corrigidos:
  - o deploy removia o acesso antigo da web ao cofre só depois de gravar os segredos do coletor, e uma falha deixava a web lendo tudo: agora remove antes e depois e aborta se sobrar qualquer papel de dados do cofre fora dos segredos da web (inclusive herdado);
  - o verificador de infra deixava passar `concat()`, outros papéis do Key Vault, parâmetro seguro no ambiente da web e identidade dupla: reescrito com expansão de variáveis e coberto por teste de mutação no CI;
  - licença pendente, vencida ou remoção no DevOps marcava como órfãs as contas do Entra e do Google: só fontes de identidade contam como desligamento;
  - acima de 1000 grupos o conector truncava e apagaria grupos e admins já salvos: agora falha a coleta; lista de usuários vazia também;
  - admin da coleção só pelo grupo com o prefixo da organização; descritores de grupo validados antes de irem para a URL; grupo apagado durante a coleta (404) sai do snapshot sem derrubar a coleta;
  - licença do DevOps nunca usada há mais de 90 dias passa a aparecer como conta inativa;
  - validação de credencial pela metade no Bicep agora é sempre avaliada.
- **Registrado como risco aberto (T38):** o cadastro de conector não exige prova de posse do tenant, domínio ou organização. Mitigação planejada na issue #42; até lá, uma instância por cliente.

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
