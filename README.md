<p align="center">
  <img src="docs/imagens/banner.svg" alt="GovernorWeb — Governança de identidade e postura de nuvem, somente leitura" width="100%">
</p>

<p align="center">
  <a href="https://github.com/palexandrino/GovernorWeb/actions/workflows/ci.yml"><img src="https://github.com/palexandrino/GovernorWeb/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/palexandrino/GovernorWeb/actions/workflows/codeql.yml"><img src="https://github.com/palexandrino/GovernorWeb/actions/workflows/codeql.yml/badge.svg" alt="CodeQL"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/palexandrino/GovernorWeb"><img src="https://api.scorecard.dev/projects/github.com/palexandrino/GovernorWeb/badge" alt="OpenSSF Scorecard"></a>
  <img src="https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white" alt="Next.js 16">
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript estrito">
  <img src="https://img.shields.io/badge/PostgreSQL-RLS-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL com RLS">
  <img src="https://img.shields.io/badge/Azure-Bicep-0078D4?logo=microsoftazure&logoColor=white" alt="Azure Bicep">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licen%C3%A7a-MIT-teal" alt="Licença MIT"></a>
</p>

<p align="center">
  <a href="#-destaques">Destaques</a> ·
  <a href="#-telas">Telas</a> ·
  <a href="#-casos-de-uso">Casos de uso</a> ·
  <a href="#-como-funciona">Como funciona</a> ·
  <a href="#-segurança">Segurança</a> ·
  <a href="#-como-rodar-localmente">Como rodar</a> ·
  <a href="#-implantação-no-azure">Azure</a> ·
  <a href="#-roadmap">Roadmap</a>
</p>

---

O **GovernorWeb** é uma plataforma open source de governança de identidade e postura de nuvem para **Microsoft** (Entra ID, Microsoft 365, Azure, Azure DevOps e Active Directory local) e **Google Workspace**. Ele responde, numa tela só:

> **Quem é esta pessoa, a que ela tem acesso em todos os tenants, quais devices são dela e o que ela fez?**

O problema é conhecido de quem cuida de acesso: a mesma pessoa tem conta no Entra, no Google, no AD e no Azure DevOps, cada sistema com o próprio console e a própria retenção de logs. Saber se um desligado ainda tem acesso, quem é admin de verdade ou o que alguém fez na última semana exige abrir vários lugares, e os logs somem antes de alguém olhar. O GovernorWeb liga as contas à pessoa, guarda a própria cópia da atividade e faz isso para várias organizações e tenants ao mesmo tempo, **sem nunca alterar nada** nos ambientes monitorados.

> [!NOTE]
> Projeto pessoal e de portfólio, em desenvolvimento ativo. A **v0.1 (Fase 1a)**, revisada na **v0.1.1**, traz os conectores Microsoft e Google, a pessoa unificada (Identity 360), a timeline de atividade e a postura de identidade, sobre a **Fase 0** (MFA, isolamento por organização, trilha de auditoria íntegra, cliente HTTP somente leitura e implantação no Azure). A pré-versão **v0.2.0-alpha.1** abre a **Fase 1b** com o inventário de credenciais de aplicativos e os devices de cada pessoa, a **v0.2.0-alpha.2** traz o conector Azure DevOps e o coletor implantável no Azure com segredos isolados da web, a **v0.2.0-alpha.3** tira a chave do Google do caminho de produção (federação de identidade), a **v0.2.0-alpha.4** permite vários clientes na mesma instância, a **v0.2.0-alpha.5** completa o Azure DevOps (admin por grupo do Entra, vínculo pelo objectId e log de auditoria na timeline) a **v0.2.0-alpha.6** traz a coleta automática por conector a **v0.2.0-alpha.7** guarda a cabeça da trilha de auditoria fora do banco, em armazenamento imutável, a **v0.2.0-alpha.8** antecipa a ponte com o GRCWeb (catálogo de métricas e API com token) a **v0.2.0-alpha.9** separa a role do banco da web e do coletor e põe a web para conferir a âncora sozinha. A pré-versão **v0.3.0-alpha.1** abre a **Fase 1c** com as detecções de ameaça de identidade e o score de risco por pessoa, a **v0.3.0-alpha.2** traz as mudanças entre coletas (drift) e os alertas por webhook, a **v0.3.0-alpha.3** traz a revisão de acesso com evidência, a **v0.3.0-alpha.4** publica as revisões na ponte com o GRCWeb e a **v0.3.0-alpha.5** traz as integrações de saída (e-mail, Microsoft Sentinel, syslog/CEF, Jira e ServiceNow). A pré-versão **v0.4.0-alpha.1** abre a **Fase 1d** com a postura de configuração do Microsoft 365 e do Google Workspace pelos baselines CISA SCuBA.

## ✨ Destaques

| Recurso | O que entrega |
| --- | --- |
| 👁️ **Somente leitura por desenho** | Permissões só de leitura em cada tenant e um cliente HTTP único com allowlist fechada de host, método, caminho e cabeçalhos. Um teste tenta escrever por cada conector e exige que falhe. |
| 🧑‍💼 **Identity 360** | Uma pessoa unificada entre Entra ID e Google Workspace (por matrícula ou e-mail, com vínculo manual), com contas, grupos, roles ativas e elegíveis no PIM, MFA, licenças, devices e as contas do Azure DevOps. AD no restante da Fase 1b. |
| 🧰 **Azure DevOps** | Usuários, nível de acesso e último acesso, grupos de segurança e quem é admin da coleção ou de projeto, inclusive por grupo do Entra aninhado. Contas ligadas à pessoa pelo objectId do Entra (convidado ou conta pessoal com e-mail igual não vira a pessoa errada) e log de auditoria na timeline. Mesmo app, sem PAT. *(v0.2.0-alpha.2 e alpha.5)* |
| 🕓 **Timeline de atividade** | Logins e auditoria do Entra e atividade de login e do console do Google numa linha do tempo por pessoa, normalizada em OCSF. Busca por IP, país, aplicativo, período e por eventos feitos pela pessoa ou sobre ela, exportação CSV/JSON com os mesmos filtros e retenção própria. |
| 🚨 **Detecções de ameaça** | Cinco regras declarativas no estilo Sigma, com técnica do MITRE ATT&CK: viagem impossível, senhas erradas seguidas de sucesso, rajada de MFA negado, role privilegiada atribuída e consentimento de aplicativo com permissão alta. Rodam no coletor sobre os eventos de cada coleta, sem ler a timeline do banco, e não duplicam entre coletas sobrepostas. Triagem por ADMIN (reconhecida ou falso positivo), registrada na trilha. Detalhes em [docs/deteccoes.md](docs/deteccoes.md). *(v0.3.0-alpha.1)* |
| 🎯 **Score de risco por pessoa** | De 0 a 100, explicável: privilégio (impacto), constatações abertas (exposição) e detecções dos últimos 30 dias (sinal), com agravante para conta privilegiada sob ataque. Na Pessoa 360, na lista de pessoas (ordenável) e na visão geral. *(v0.3.0-alpha.1)* |
| 🛡️ **Postura de identidade** | 21 regras com referência de mercado (CISA SCuBA, CIS, PCI DSS, ISO 27001): admin sem MFA ou sem MFA resistente a phishing, Global Admins fora da faixa, role permanente com PIM disponível, autenticação legada, contas e convidados inativos, conta órfã, conta do DevOps sem identidade no Entra, grupo do Entra em admin do DevOps sem membros lidos, conflito de unificação, licença em conta desabilitada, credencial de aplicativo vencida ou vencendo, segredo com validade longa, aplicativo sem dono, device sem criptografia, fora de conformidade ou sem contato. |
| 🏛️ **Postura de configuração (SCuBA)** | Como o tenant está configurado, pelos baselines CISA SCuBA: 15 regras do Entra ID (acesso condicional para MFA, MFA resistente a phishing, legado, código de dispositivo, risco, métodos fracos, consentimento de aplicativos, convidados e senha) e 8 do Google Workspace (2SV imposta por OU, métodos, confiança no dispositivo, sessão, senha, recuperação de super admin, apps menos seguros e de terceiros). Placar por tenant; parte sem permissão fica **não avaliada**, nunca conforme. *(v0.4.0-alpha.1)* |
| 🔁 **Mudanças entre coletas** | O que mudou desde a coleta anterior: role privilegiada concedida ou removida, MFA removido, conta reativada ou criada e credencial nova em aplicativo, calculado no coletor dentro da transação da coleta. A primeira coleta é a linha de base, e ativação do PIM ou leitura parcial não viram falso alarme. Detalhes em [docs/mudancas.md](docs/mudancas.md). *(v0.3.0-alpha.2)* |
| 📣 **Alertas e integrações de saída** | Detecções e mudanças de severidade alta vão para webhook (Teams, Slack, SOAR), e-mail, Microsoft Sentinel (identidade gerenciada, sem chave), syslog em CEF sobre TLS, Jira ou ServiceNow, cada canal com severidade, fila e tentativas próprias. Fila na mesma transação (nada se perde nem duplica, nem chamado em dobro), conteúdo sem dado pessoal: só a categoria, o id e o link para a tela. Detalhes em [docs/alertas.md](docs/alertas.md). *(webhook v0.3.0-alpha.2; demais v0.3.0-alpha.5)* |
| ✅ **Revisão de acesso** | Campanhas sobre contas privilegiadas, convidados, um conector ou contas sem uso. O banco congela a foto de cada conta (a evidência), o ADMIN decide manter ou revogar (com motivo), **ninguém revisa o próprio acesso** e a coleta seguinte mostra se a revogação foi aplicada. Exportação em CSV para o auditor. Detalhes em [docs/revisao-acesso.md](docs/revisao-acesso.md). *(v0.3.0-alpha.3)* |
| 🔑 **Credenciais de aplicativos** | Registros de aplicativo e service principals com segredo ou certificado, com vencimento e dono. Só metadados: o valor da credencial nunca é lido. *(v0.2.0-alpha.1)* |
| 💻 **Devices da pessoa** | Entra ID, Intune (opcional) e Google (móvel e ChromeOS) ligados à pessoa pelas contas, com conformidade, criptografia e último contato. Não é MDM. *(v0.2.0-alpha.1)* |
| 📡 **Operação visível** | Coleta automática por conector (1, 6, 12 ou 24 horas), heartbeat do coletor, alerta de lacuna quando uma fonte fica sem coleta perto da retenção da origem, histórico completo por conector e teste de acesso que valida o consentimento sem coletar. |
| 🧹 **Contas órfãs** | Pessoa desabilitada (ou removida) numa fonte e ainda ativa em outra. Crítica quando a conta que sobrou é privilegiada. |
| 🏢 **Multi-tenant de verdade** | Organização → tenants e domínios → subscriptions, numa visão só, com isolamento por Row-Level Security no banco. |
| 🔑 **Nenhum segredo de cliente guardado** | App multi-tenant com certificado ou federated credential; Google com escopos `.readonly` e workload identity federation. |
| 🧾 **Trilha de auditoria íntegra** | Log append-only com hash encadeado calculado pelo banco e âncora externa: a cada hora, a cabeça da cadeia de cada organização vai para o Log Analytics e para um Blob imutável (WORM), com alertas se a exportação parar ou divergir. A verificação recalcula a cadeia fora do banco e compara com as âncoras, então reescrever o log com os hashes recalculados, mesmo com a role dona, deixa rastro. Registra também quem consultou a atividade de quem (LGPD). |
| 🔐 **MFA para todo operador** | Login corporativo (Entra ID ou Google, sem convidados) e TOTP próprio, com bloqueio de replay e de força bruta. |
| 🔗 **Ponte com o GRCWeb** | Catálogo versionado de 20 métricas (MFA de admins, contas órfãs, inativas, credenciais vencidas, detecções sem triagem há mais de 24 horas, roles privilegiadas concedidas, dias desde a última revisão de acesso, revogações não aplicadas, pessoas em risco alto, cobertura de coleta, integridade da trilha…), mapeado para ISO 27001, PCI DSS, CIS e LGPD, servido por API com token só leitura e só agregados, junto com o resumo das revisões de acesso encerradas (que o GRCWeb guarda como evidência). O [GRCWeb](https://github.com/palexandrino/GRCWeb) lê, compara com o limiar de cada controle e abre achado quando há desvio. Contrato em [docs/api-metricas.md](docs/api-metricas.md). |

## 🖥 Telas

Telas com dados fictícios de demonstração (Empresa Demo, pessoas e tenants inventados; script em `scripts/demo-seed.ts`).

### Visão geral
Pessoas, contas, contas privilegiadas, constatações abertas, detecções dos últimos 30 dias e pessoas em risco alto, o que pede atenção primeiro e a situação de cada fonte.

<img src="docs/screenshots/07-visao-geral.png" alt="Visão geral com indicadores, constatações críticas e situação das fontes" width="100%">

### Pessoa 360
Todas as contas da pessoa em cada fonte, com situação e MFA, roles ativas e elegíveis, licenças, grupos e a timeline de atividade com busca avançada (IP, país, aplicativo, período, feito por ela ou sobre ela) e exportação. Cada consulta fica registrada na auditoria, com os filtros usados.

<img src="docs/screenshots/09-pessoa-360.png" alt="Pessoa 360 com contas no Entra e no Google, roles, licenças, grupos e timeline" width="100%">

### Detecções
Sinais de ataque encontrados nos logs de cada coleta, com a evidência (país, IP, intervalo, permissões), a técnica do MITRE ATT&CK e a triagem do ADMIN (reconhecer, falso positivo com motivo, reabrir). A lista mostra dado de atividade das pessoas: só ADMIN ou leitor com acesso à timeline a veem, e cada consulta vai para a trilha de auditoria. No exemplo, a senha do Bruno (User Administrator, sem MFA) é descoberta a partir de Lisboa, 15 minutos depois de um login dele no Brasil.

<img src="docs/screenshots/17-deteccoes.png" alt="Detecções com viagem impossível, força bruta, rajada de MFA, role privilegiada atribuída e consentimento de aplicativo" width="100%">

### Risco da pessoa
O score explica de onde vem cada ponto. Na mesma tela, as detecções da pessoa ao lado das constatações de postura e, na timeline, as 12 senhas erradas seguidas do login com sucesso.

<img src="docs/screenshots/18-pessoa-risco.png" alt="Pessoa 360 com score de risco 100, detecções, constatações e timeline do ataque" width="100%">

### Mudanças entre coletas
O que mudou desde a coleta anterior, por tipo e período, com a conta ou o aplicativo afetado. No exemplo, entre duas coletas do Entra o Bruno ganhou User Administrator e perdeu o MFA, a conta da Carla foi reativada e o aplicativo Relatórios BI ganhou um segredo novo. Os dois primeiros, de severidade alta, foram para o webhook.

<img src="docs/screenshots/19-mudancas.png" alt="Mudanças entre coletas: role concedida, MFA removido, conta reativada, credencial nova e role removida" width="100%">

### Revisão de acesso
A foto de cada conta no momento da abertura, a decisão com o motivo e, para as revogações, o que a coleta mais recente mostra. No exemplo, o User Administrator do Bruno continua lá (acesso ainda existe), o Application Administrator do Eduardo já saiu (revogação aplicada) e as contas da própria Ana ficam para outro administrador decidir.

<img src="docs/screenshots/21-revisao.png" alt="Revisão semestral de contas privilegiadas com decisões, revogação aplicada e acesso ainda existente" width="100%">

### Postura de identidade
Constatações agrupadas por regra, com a referência de mercado e a recomendação. Somem sozinhas quando o problema é corrigido na fonte e ficam no histórico como resolvidas.

<img src="docs/screenshots/10-postura.png" alt="Postura de identidade com admin sem MFA, conta órfã, contas inativas e role permanente" width="100%">

### Postura de configuração (CISA SCuBA)
Um placar por tenant: regras conformes, não avaliadas (faltou permissão) e constatações por severidade. Política em modo relatório não conta como proteção, e a 2SV do Google é avaliada OU por OU.

<img src="docs/screenshots/22-postura-tenant.png" alt="Placar SCuBA do tenant Microsoft com 9 de 15 regras conformes e do Google Workspace com 4 de 8, com as constatações por severidade" width="100%">

### Aplicativos e credenciais
Registros de aplicativo e service principals com segredo ou certificado, filtráveis por vencidas e por vencimento em 30 dias, com os donos. Só metadados (tipo, nome, início e fim).

<img src="docs/screenshots/14-aplicativos.png" alt="Aplicativos com credenciais vencidas, vencendo e válidas, e aplicativo sem dono" width="100%">

### Devices
Inventário só leitura do Entra ID, do Intune e do Google, com a pessoa de cada aparelho, conformidade, criptografia e último contato. Filtros por risco e por device sem pessoa; a mesma tabela aparece na Pessoa 360.

<img src="docs/screenshots/15-dispositivos.png" alt="Lista de devices com conformidade, criptografia e pessoa vinculada" width="100%">

### Azure DevOps e conta órfã
A mesma pessoa com contas no Entra ID, no Google e no Azure DevOps. Desativada no Entra, ela segue ativa no DevOps como *Project Collection Administrator*: o GovernorWeb aponta a conta órfã como crítica.

<img src="docs/screenshots/16-pessoa-devops.png" alt="Pessoa 360 com contas no Entra, Google e Azure DevOps e conta órfã crítica" width="100%">

<details>
<summary><b>Pessoas, conectores e configurações</b></summary>

**Pessoas**, com filtro por situação e por role privilegiada, e ordenação por risco:

<img src="docs/screenshots/08-pessoas.png" alt="Lista de pessoas com fontes, MFA, último login e constatações" width="100%">

**Conectores**, com estado do coletor, alerta de lacuna por fonte, consentimento do administrador, coleta automática (a cada 1, 6, 12 ou 24 horas) ou sob demanda, teste de acesso e histórico com avisos (ex.: PIM sem licença):

<img src="docs/screenshots/11-conectores.png" alt="Conectores Microsoft, Google e Azure DevOps com coleta automática e coletas recentes" width="100%">

**Histórico completo do conector**, com contagens por estado, coletas agendadas e manuais, testes de acesso e paginação:

<img src="docs/screenshots/13-historico-conector.png" alt="Histórico de coletas e testes de acesso de um conector" width="100%">

**Configurações**: retenção e quem pode ver a timeline (LGPD), integridade da trilha de auditoria com a última âncora externa e a conferência independente feita pela web direto no armazenamento imutável, estado de cada integração de saída (e-mail, Jira, Sentinel e webhook no exemplo, um deles aguardando nova tentativa) e tokens de API da ponte com o GRCWeb:

<img src="docs/screenshots/12-configuracoes.png" alt="Configurações com retenção, acesso à timeline, integridade da trilha de auditoria, estado das integrações de saída por canal e tokens de API para o GRCWeb" width="100%">

</details>

### Login corporativo
Entra ID ou Google Workspace; o segundo fator é pedido em seguida. As mensagens de erro são genéricas e não revelam se a conta existe.

<img src="docs/screenshots/01-login.png" alt="Tela de login com Microsoft Entra ID e Google Workspace" width="100%">

### Ativação do MFA
TOTP obrigatório para todo operador, com QR Code e chave manual. O segredo é cifrado com AES-256-GCM no banco.

<img src="docs/screenshots/03-mfa-ativacao.png" alt="Ativação do segundo fator com QR Code" width="100%">

<details>
<summary><b>Escolha da organização</b></summary>

O operador só vê as organizações das quais é membro, com o papel em cada uma. A escolha é validada no servidor.

<img src="docs/screenshots/05-escolha-organizacao.png" alt="Escolha da organização com papel Admin ou Leitor" width="100%">

</details>

<details>
<summary><b>Confirmação do MFA e acesso negado</b></summary>

<img src="docs/screenshots/04-mfa-confirmacao.png" alt="Confirmação do código de 6 dígitos" width="100%">

<img src="docs/screenshots/02-login-acesso-negado.png" alt="Login com mensagem de acesso negado" width="100%">

</details>

## 🎯 Casos de uso

#### Desligamento sem conta esquecida
A pessoa saiu da empresa, foi desativada no Entra, mas continua ativa no Google Workspace, no AD local ou no Azure DevOps. O GovernorWeb liga as contas à mesma pessoa e aponta o que sobrou.

#### Quem é admin de verdade
Global Admins, roles elegíveis no PIM, Owner herdado por management group, super admins do Google e grupos privilegiados do AD, numa lista só, com quem não usa MFA resistente a phishing em destaque.

#### Investigação de incidente
"O que essa conta fez nos últimos dias?" vira uma consulta na timeline da pessoa, com sign-ins, mudanças no diretório e ações no M365 e no Google. Como o GovernorWeb guarda a própria cópia, a resposta existe mesmo depois que a origem apagou o log.

#### Revisão periódica de acesso
Campanhas em que o administrador confirma ou pede revogação, sem poder revisar o próprio acesso. A decisão fica registrada como evidência para ISO 27001 (A.5.18), PCI DSS (7.2.4) e LGPD, e a coleta seguinte mostra se a revogação foi executada pelo processo de quem usa. *(v0.3.0-alpha.3)*

#### Consultorias e áreas que atendem vários ambientes
Vários clientes ou empresas do grupo, cada um com seus tenants, sob um único painel, com os dados de cada organização isolados no banco.

#### Evidência contínua para o GRC
Em vez de um print por trimestre, o controle "administradores com MFA" é medido a cada coleta e lido pelo GRCWeb com valor, data, escopo e hash do snapshot (v0.2.0-alpha.8).

### Quem faz o quê

| Perfil | Uso típico |
| --- | --- |
| **ADMIN** | Área de SI ou de identidade: conecta tenants, pede coletas, corrige vínculos de pessoa, define a retenção e concede acesso à timeline. |
| **LEITOR** | Auditoria, gestão ou SOC: consulta pessoas, acessos e postura, sem alterar configuração. A timeline (dado pessoal) só com acesso concedido por um ADMIN. |

Os dois perfis existem por organização. Um operador pode ser ADMIN numa organização e LEITOR em outra, e não enxerga as organizações das quais não é membro.

## ⚙ Como funciona

```mermaid
flowchart LR
    subgraph Fontes["Tenants monitorados (só leitura)"]
        MS["Microsoft<br/>Entra · M365 · Azure"]
        GW["Google Workspace"]
        AD["AD on-premises"]
        DO["Azure DevOps"]
    end

    subgraph Plataforma["GovernorWeb"]
        COL["Coletores<br/>cliente HTTP com allowlist"]
        DB[("PostgreSQL 16<br/>RLS por organização<br/>auditoria com hash encadeado")]
        WEB["Painel web<br/>Next.js · MFA"]
    end

    OP["👤 Operador"]
    GRC["GRCWeb"]
    SIEM["Sentinel · syslog · webhook"]

    MS -->|"GET / consultas"| COL
    GW -->|"GET .readonly"| COL
    DO -->|"GET"| COL
    AD -.->|"coletor local, só saída HTTPS"| COL
    COL --> DB
    WEB --> DB
    OP -->|"OIDC + TOTP"| WEB
    DB -->|"métricas (pull, token só leitura)"| GRC
    DB -->|"eventos e achados em OCSF"| SIEM
```

1. **Consentimento:** cada tenant aprova um app coletor com permissões só de leitura. As permissões, o motivo de cada uma e como revogar ficam em [docs/permissions.md](docs/permissions.md).
2. **Coleta:** um ADMIN pede a coleta; o processo coletor (separado da web) pega da fila, lê inventário e logs desde a última coleta e normaliza os eventos num esquema comum baseado em OCSF.
3. **Pessoa unificada:** cada conta e cada evento são ligados a uma pessoa, por e-mail, UPN, employeeId ou vínculo manual. Se matrícula e e-mail apontarem para pessoas diferentes, a conta não é vinculada e vira constatação.
4. **Postura e detecção:** regras de postura apontam o que está fora do esperado (admin sem MFA, conta órfã, convidado antigo, autenticação legada) e são recalculadas a cada coleta. As regras de detecção rodam sobre os eventos que a coleta acabou de ler, em memória, e o score de risco junta privilégio, postura e detecções.
5. **Saída:** o painel mostra; integrações levam eventos e achados ao SIEM, a tickets e, na Fase 2, ao GRCWeb. Ninguém age no tenant pelo GovernorWeb.

A visão completa (módulos, modelo de acesso por plataforma, pipeline de logs, requisitos não funcionais e riscos) está em **[docs/arquitetura.md](docs/arquitetura.md)**.

## 🔒 Segurança

O GovernorWeb concentra o mapa de acessos e a atividade de organizações inteiras. Para um atacante, seria um alvo de altíssimo valor, por isso a segurança dele é o próprio argumento do projeto. Cada bloco passa por revisão independente antes de entrar, e os achados ainda abertos ficam registrados com prazo em [docs/security-exceptions.md](docs/security-exceptions.md).

| Camada | Controles |
| --- | --- |
| **Tenants monitorados** | Permissões só de leitura; cliente HTTP único com allowlist de host, método, caminho e cabeçalhos; corpos de consulta validados por esquema estrito e re-serializados; sem redirecionamento; teste de escrita bloqueada por conector; token por certificado (Microsoft) e delegação só `.readonly` (Google), sem SDK com cliente HTTP próprio |
| **Timeline e detecções (LGPD)** | Leitura restrita por RLS a ADMIN ou leitor autorizado, também para a evidência das detecções (o score usa só contagens); consultas e exportações registradas na auditoria; triagem só por ADMIN, em nome próprio e com data carimbada pelo banco; o coletor detecta sem ler a timeline; retenção configurável aplicada a cada coleta e de hora em hora pelo coletor; exportação protegida contra injeção de fórmula |
| **Autenticação** | OIDC com Entra ID (sem convidados B2B) ou Google (domínio restrito); TOTP obrigatório, com segredo cifrado, bloqueio de replay e limites de tentativa |
| **Sessão** | JWT cifrado (JWE) em cookie `__Secure-`; inatividade de 2 h e limite absoluto de 12 h; revogação de todas as sessões no logout; papel e vínculo revalidados no banco |
| **Isolamento** | Row-Level Security com FORCE; web e coletor com roles próprias, que não são donas das tabelas e não têm BYPASSRLS: a web não grava dados coletados nem chama as funções do coletor, e o coletor não lê MFA, sessões nem tokens (o coletor recusa partir com outra role); contexto de organização por transação; testes negativos de vazamento e da matriz de privilégios nas duas direções |
| **Multi-cliente** | Cada tenant, domínio ou organização do DevOps só entra depois de autorizado pelo operador da plataforma para uma organização (`npm run autorizar`, fora do painel); trigger no banco recusa o resto, identificador único na instância, recusa genérica e auditada; revogar interrompe as coletas |
| **Alertas e mudanças** | Conteúdo dos alertas sem dado pessoal em todos os canais; credenciais de saída só no Key Vault e só para o coletor (verificador de infra com mutações); Sentinel sem chave, pela identidade gerenciada com papel só na DCR; SMTP e syslog só com TLS conferido; uma fila por canal e consulta antes de abrir chamado (T47). Corpo do webhook sem dado pessoal (categoria, severidade e link para a tela); URL e segredo só no ambiente do coletor, nunca no banco nem na web; cliente próprio com destino fixo, só POST, sem redirecionamento e sem ler a resposta; assinatura HMAC-SHA256 com timestamp; fila na mesma transação da coleta, sem duplicata; mudanças só inseridas pelo coletor e nunca alteradas |
| **Revisão de acesso** | Foto das contas gravada pelo próprio banco (a web não insere itens); decisão só por ADMIN, em nome próprio, com data do banco e nunca sobre o próprio acesso (segregação de funções no trigger); campanha encerrada imutável; exportação protegida contra injeção de fórmula; tudo na trilha |
| **Integridade** | Trilha de auditoria append-only com hash SHA-256 encadeado calculado pelo banco; cabeça da cadeia guardada fora do banco (Log Analytics e Blob imutável) e conferida duas vezes sem função do banco: pelo coletor e, de forma independente, pela web, só com leitura no Blob; funções `SECURITY DEFINER` com `search_path` fixo |
| **Dados** | AES-256-GCM com id de chave e AAD; logger com redação de campos sensíveis; privilégio concedido por id estável, nunca por e-mail |
| **Navegador** | CSP com nonce e `strict-dynamic`, `frame-ancestors 'none'`, HSTS e demais cabeçalhos de segurança |
| **Infraestrutura (Azure)** | Rede privada com NSGs; PostgreSQL e Key Vault sem acesso público; segredos só no Key Vault, lidos por identidade gerenciada e por segredo (a web e o coletor têm conexões de banco separadas); painel restrito a faixas de IP; migração e bootstrap em container privado, apagado ao fim; TLS verificado; o CI recusa template que cruze segredos ou papéis entre web e coletor |
| **Cadeia de suprimentos** | CodeQL, Semgrep, gitleaks, OSV-Scanner, Trivy (dependências, IaC e imagens), SBOM CycloneDX, OpenSSF Scorecard, Dependabot e Actions fixadas por SHA |

Mais detalhes:

- Modelo de ameaças (STRIDE): [docs/threat-model.md](docs/threat-model.md)
- Política e canal privado de reporte: [SECURITY.md](SECURITY.md)
- Regras de desenvolvimento seguro: [CLAUDE.md](CLAUDE.md), seção "Padrão de segurança e qualidade"

## 🧱 Stack

| Camada | Tecnologia |
| --- | --- |
| Web | Next.js 16 (App Router), React 19, TypeScript estrito, Tailwind 4 |
| Autenticação | NextAuth (Entra ID e Google), TOTP com otplib |
| Validação | Zod |
| Banco | PostgreSQL 16, Prisma 7 com adapter `pg`, RLS, timeline particionada por mês |
| Coleta | Processo separado (`npm run coletor`), fila em tabela com `SKIP LOCKED`, eventos em OCSF |
| Testes | Vitest (unitários e contra PostgreSQL real) |
| Infraestrutura | Docker, Bicep (Azure Container Apps ou App Service, PostgreSQL Flexible Server, Key Vault, NAT Gateway) |
| CI | GitHub Actions |

<details>
<summary><b>Estrutura do projeto</b></summary>

```text
src/
  app/                  telas (login, MFA, painel, pessoas, postura, conectores) e rotas de API
  coletor/              processo coletor (lê a fila e executa as coletas)
  components/           componentes visuais
  lib/
    auth.ts             NextAuth, sessão, MFA e eventos de segurança
    coleta/             cliente HTTP somente leitura, allowlist e conectores Microsoft e Google
    identidade/         gravação do snapshot e unificação de pessoas
    postura/            regras de postura de identidade
    db/                 Prisma com contexto de organização (RLS)
    cripto.ts, log.ts   cifragem e logger com redação
  proxy.ts              CSP com nonce e cabeçalhos de segurança
prisma/                 schema e migrações (SQL revisado à mão: RLS, triggers, funções)
scripts/bootstrap.ts    primeira organização e primeiro ADMIN
scripts/demo-seed.ts    dados fictícios de demonstração (prints)
infra/
  db/                   roles do banco, migração e bootstrap em container
  azure/                Bicep (Container Apps, Web App, base comum) e scripts de implantação
docs/                   arquitetura, implantação, permissões, ameaças e exceções
```

</details>

## 🚀 Como rodar localmente

Pré-requisitos: Node.js 22.12+, Docker e um app registration no Entra ID (ou cliente OAuth do Google) de um **tenant de laboratório seu**.

```bash
cp .env.example .env                 # preencha os valores
cp coletor.env.example .env.coletor # chaves dos tenants (só o coletor lê)
docker compose up -d db              # PostgreSQL 16 em 127.0.0.1:5432

# Roles do banco (uma vez; pode repetir para trocar senhas)
docker compose exec -T db psql -U postgres -d governorweb \
  -v owner_password=SENHA_OWNER -v app_password=SENHA_APP -v coletor_password=SENHA_COLETOR \
  < infra/db/00-roles.sql

npm ci
npm run prisma:deploy                # aplica as migrações com a role dona
npm run dev                          # http://localhost:3000
npm run coletor                      # em outro terminal: executa as coletas da fila
```

Para conectar um tenant Microsoft de laboratório: crie um app registration **multi-tenant** com certificado (sem client secret), adicione as permissões de aplicação de [docs/permissions.md](docs/permissions.md), preencha `GW_MS_*` no `.env.coletor` (o client ID também no `.env`, para o link de consentimento), cadastre o tenant em **Conectores** e abra o link de consentimento. Para o Google, crie a service account, autorize os escopos `.readonly` na delegação em todo o domínio e preencha `GW_GOOGLE_*`.

Na primeira instalação, entre no painel uma vez, configure o TOTP e rode o bootstrap. O privilégio é dado pelo id estável do operador, nunca pelo e-mail:

```bash
npm run bootstrap -- --listar                                   # mostra quem já fez login
npm run bootstrap -- --organizacao "Minha Empresa" --operador <id>
```

<details>
<summary><b>Variáveis de ambiente</b></summary>

| Variável | Para quê |
| --- | --- |
| `DATABASE_URL` | `.env`: conexão da web (role `governorweb_app`, sem posse das tabelas). `.env.coletor`: conexão do coletor (role `governorweb_coletor`, privilégios próprios; o coletor não sobe com outra role) |
| `DATABASE_URL_MIGRATE` | Conexão de migração e bootstrap (role `governorweb_owner`) |
| `NEXTAUTH_URL`, `NEXTAUTH_SECRET` | URL pública e segredo da sessão (`openssl rand -base64 48`) |
| `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `ENTRA_TENANT_ID` | Login dos operadores com Entra ID (GUID do tenant, não `common`) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_ALLOWED_DOMAIN` | Login com Google (opcional, domínio obrigatório) |
| `TOTP_ENCRYPTION_KEY` | Chave AES-256 dos segredos TOTP (`openssl rand -hex 32`) |
| `GW_MS_CLIENT_ID`, `GW_MS_CERT_PEM`, `GW_MS_KEY_PEM` | `.env.coletor`: app multi-tenant do coletor Microsoft, certificado e chave privada (sem client secret). O client ID, público, também vai no `.env` da web |
| `GW_GOOGLE_SA_EMAIL`, `GW_GOOGLE_SA_KEY_PEM` | `.env.coletor`: service account do coletor Google (delegação em todo o domínio, só `.readonly`) |
| `GW_COLETOR_INTERVALO_MS`, `GW_RETENCAO_INTERVALO_MS`, `GW_AGENDAMENTO_INTERVALO_MS` | `.env.coletor`: intervalo de procura na fila (padrão 15 s), da retenção em todas as organizações (padrão 1 h) e da conferência das coletas agendadas (padrão 1 min) |
| `POSTGRES_SUPERUSER_PASSWORD` | Só para o PostgreSQL do docker-compose local |

Os modelos comentados estão em [.env.example](.env.example) (web) e [coletor.env.example](coletor.env.example) (coletor). As chaves dos tenants ficam só no arquivo do coletor: a aplicação web nunca as recebe.

</details>

### Comandos

```bash
npm run lint && npm run typecheck
npm test                             # unitários (allowlist, escrita bloqueada, conectores, token, unificação, postura)
npm run test:db                      # RLS, auditoria, coleta de ponta a ponta, timeline e fila contra PostgreSQL real
npm run autorizar -- --listar        # operador da plataforma: autorizações de tenant, domínio e organização do DevOps
```

## ☁ Implantação no Azure

Dois caminhos prontos, com a mesma base segura:

| | Azure Container Apps | App Service (Web App) |
| --- | --- | --- |
| Template | `infra/azure/containerapps.bicep` | `infra/azure/webapp.bicep` |
| Custo base | Por uso da réplica | Plano B1 ou superior |
| Rede | VNet com workload profiles e NAT Gateway | VNet Integration com "route all" e NAT Gateway |

```bash
infra/azure/implantar.sh containerapps <resource-group>    # ou: webapp
infra/azure/bootstrap.sh <resource-group> --listar
```

O script implanta em três etapas: **base e segredos**, **migração** (em container privado; o script espera o fim, exige sucesso e apaga o container) e **aplicação**. Os segredos entram por variáveis de ambiente e vão direto para o Key Vault. Passo a passo em **[docs/implantacao-azure.md](docs/implantacao-azure.md)**.

> [!IMPORTANT]
> Na v0.1, o **coletor** roda localmente ou pelo docker-compose (`docker compose --profile coletor up -d coletor`). A implantação dele no Azure, com controle de saída de rede, entra na Fase 1b (ver E3 em [docs/security-exceptions.md](docs/security-exceptions.md)).

## 🗺 Roadmap

Cada etapa sai como uma versão pública. O escopo vem da rotina de uma área de segurança e da comparação com ferramentas de mercado de ISPM, IGA, ITDR e CSPM. Sugestões e contribuições são bem-vindas pelas [issues](https://github.com/palexandrino/GovernorWeb/issues).

### ✅ Fase 0 — Fundação de segurança (entregue)
- [x] Login com Entra ID ou Google, TOTP obrigatório e sessão com limite absoluto e revogação.
- [x] Isolamento por organização com Row-Level Security (FORCE) e testes negativos.
- [x] Trilha de auditoria append-only com hash encadeado e verificação da cadeia.
- [x] Cliente HTTP somente leitura com allowlist e teste de escrita bloqueada.
- [x] CI com CodeQL, Semgrep, gitleaks, OSV-Scanner, Trivy, SBOM e Scorecard.
- [x] Implantação no Azure (Container Apps ou Web App) com rede privada, Key Vault e migração bloqueante.
- [x] Revisão independente de segurança do código e da infraestrutura.

### ✅ Fase 1a — Identidade e atividade (v0.1, entregue)
- [x] **Conectores e onboarding:** tenants Microsoft (certificado, sem client secret) e domínios Google (delegação só `.readonly`), link de consentimento, coleta sob demanda e histórico com avisos.
- [x] **Identity 360:** pessoa unificada por matrícula ou e-mail, com vínculo manual; contas, grupos, roles do Entra (ativas e elegíveis no PIM), roles do Google, MFA e licenças.
- [x] **Timeline de atividade** por pessoa (OCSF), com filtros, exportação CSV/JSON, retenção configurável e acesso restrito e auditado.
- [x] **Postura de identidade:** admin sem MFA ou sem MFA resistente a phishing, Global Admins fora da faixa, role permanente com PIM, autenticação legada, contas e convidados inativos, licença em conta desabilitada.
- [x] **Contas órfãs** entre sistemas.
- [x] Coletor em processo separado, com fila no próprio PostgreSQL.
- [x] **v0.1.1:** busca avançada na timeline, heartbeat do coletor e alerta de lacuna, histórico completo e teste de acesso do conector, testes de rota e diagramas de arquitetura.

### 🖥 Fase 1b — Mais fontes (v0.2)
- [x] **Coletor no Azure** (v0.2.0-alpha.2): Container App sem ingress, identidade própria e acesso ao Key Vault por segredo, conferido no CI.
- [x] **Google sem chave** (v0.2.0-alpha.3): federação de identidade de carga de trabalho com a identidade gerenciada do coletor e `signJwt` validado na allowlist.
- [x] **Vários clientes na mesma instância** (v0.2.0-alpha.4): autorização de cada tenant, domínio e organização do DevOps pelo operador da plataforma, imposta no banco (T38).
- [x] **Coleta agendada** por conector (v0.2.0-alpha.6): 1, 6, 12 ou 24 horas, em nome de quem agendou e suspensa se ele deixar de ser ADMIN.
- [x] **Âncora externa da trilha de auditoria** (v0.2.0-alpha.7): cabeça da cadeia no Log Analytics e em Blob imutável, verificação por comando e aviso na tela quando a exportação atrasa.
- [x] **Role própria do coletor e testemunha na web** (v0.2.0-alpha.9): web e coletor com privilégios de banco separados e conexão própria no Key Vault; a tela de Configurações confere a âncora direto no Blob, sem passar pelo coletor.
- [ ] **AD on-premises:** coletor leve por LDAPS, só saída HTTPS; higiene e indicadores de exposição (AdminSDHolder, SPN, delegação irrestrita, krbtgt, LAPS).
- [x] **Certificados e segredos** (v0.2.0-alpha.1): só metadados, com alerta de vencimento, segredo de validade longa e aplicativo sem dono.
- [x] **Devices da pessoa** (v0.2.0-alpha.1): Entra, Intune (opcional) e Google, sem MDM. Os computadores do AD local entram com o coletor on-premises.
- [x] **Guia de onboarding** ([docs/onboarding.md](docs/onboarding.md)) para conectar um tenant de laboratório passo a passo.
- [x] **Azure DevOps** (v0.2.0-alpha.2): usuários, nível de acesso, grupos e admins da coleção ou de projeto, unificados com a pessoa.
- [x] **Azure DevOps completo** (v0.2.0-alpha.5): admin por grupo do Entra aninhado, vínculo pelo objectId e log de auditoria na timeline.

### 🚨 Fase 1c — Detecção e resposta (v0.3)
- [x] **Detecções** no estilo Sigma (v0.3.0-alpha.1): viagem impossível, falhas seguidas de sucesso, rajada de MFA, novo admin, consentimento de app com permissão alta, com triagem registrada.
- [x] **Score de risco** por pessoa (v0.3.0-alpha.1): privilégio, exposição e detecções, explicável.
- [x] **Drift** entre coletas (v0.3.0-alpha.2): role privilegiada concedida ou removida, MFA removido, conta reativada ou criada, credencial nova.
- [x] **Alertas por webhook** (v0.3.0-alpha.2): fila na mesma transação, assinatura HMAC, sem dado pessoal no corpo.
- [x] **Integrações de saída** (v0.3.0-alpha.5): e-mail, Microsoft Sentinel (Logs Ingestion API), syslog/CEF sobre TLS, Jira e ServiceNow, com severidade e fila por canal.
- [x] **Revisão de acesso** (v0.3.0-alpha.3): campanhas por escopo, foto como evidência, segregação de funções e conferência da revogação pela coleta.
- [ ] Revisor designado por campanha (o gestor da área).
- [ ] Configuração das integrações de saída por organização (hoje, uma por implantação).

### ☁ Fase 1d — Postura de nuvem e SaaS (v0.4)
- [ ] **CSPM Azure** via Resource Graph, com custo e forecast, e Azure RBAC herdado por pessoa.
- [x] **Lacunas de Conditional Access** (políticas em modo relatório ou desativadas, sem exigência de MFA, contagem de exclusões) (v0.4.0-alpha.1).
- [x] **Postura M365 (Entra ID) e Google Workspace** com baselines CISA SCuBA (v0.4.0-alpha.1).
- [ ] Testes do Maester e baselines de Exchange, Teams, SharePoint e Gmail.
- [ ] Módulo PowerShell opcional para Exchange e Teams.

### 🔗 Fase 2 — Ponte com o GRCWeb
- [x] Catálogo versionado de métricas por controle, com limiar sugerido (v0.2.0-alpha.8, antecipado).
- [x] Mapeamento para ISO 27001, PCI DSS, LGPD e CIS.
- [x] API só leitura com token por organização para o GRCWeb consumir; no GRCWeb, desvio abre achado e a divergência com o teste do controle aparece (GRCWeb v0.9.0).
- [ ] Divergência visível também no GovernorWeb (o GRCWeb devolvendo o status do controle).
- [ ] Métricas de nuvem (CSPM do Azure) e de M365/Google quando as etapas 1d entrarem.

### 🔭 Depois
- [ ] Agentes de IA e identidades não humanas como classe própria.
- [ ] AWS e GCP.
- [ ] Interface em inglês.

## 📄 Licença

[MIT](LICENSE) © 2026 Patrick Figueiredo Alexandrino

## 👤 Autor

**Patrick Figueiredo Alexandrino** · Segurança da Informação (SecOps, Cloud Security e GRC)

[![LinkedIn](https://img.shields.io/badge/LinkedIn-pfalexandrino-0A66C2?logo=linkedin&logoColor=white)](https://www.linkedin.com/in/pfalexandrino)
[![GitHub](https://img.shields.io/badge/GitHub-palexandrino-181717?logo=github&logoColor=white)](https://github.com/palexandrino)
