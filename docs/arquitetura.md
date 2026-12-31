# Visão do produto e arquitetura

Este documento detalha o que o GovernorWeb faz, como ele lê os ambientes sem alterar nada e como as peças se encaixam. O resumo fica no [README](../README.md); as regras de desenvolvimento ficam no [CLAUDE.md](../CLAUDE.md).

## A pergunta que o produto responde

> **Quem é esta pessoa, a que ela tem acesso em todos os tenants, quais devices são dela e o que ela fez?**

Hoje essa resposta está espalhada entre o Entra ID, o Microsoft 365, o Azure, o Azure DevOps, o Active Directory local e o Google Workspace. Cada um tem o próprio console, a própria noção de "usuário" e a própria retenção de logs. O GovernorWeb junta tudo numa visão por pessoa, para várias organizações e tenants ao mesmo tempo, e só lê.

## Posicionamento

O GovernorWeb não compete como mais um scanner de nuvem. Como CSPM puro, o espaço já tem opções maduras: plataformas CNAPP comerciais, o Defender for Cloud e o Prowler no open source. Ele se diferencia em três frentes:

| Frente | O que entrega |
| --- | --- |
| **Identity 360** | Uma pessoa unificada entre Entra ID, Google Workspace, AD local e Azure DevOps, com todos os acessos, devices e uma timeline única de ações. No mercado, isso fica espalhado entre ferramentas pagas de ISPM, IGA e SIEM. |
| **Consolidação multi-tenant** | Organização → tenants e domínios → subscriptions, numa visão só, com permissão concedida por cada tenant. |
| **Ponte para o GRC** | Postura e acessos viram métricas de controle e evidência para o [GRCWeb](https://github.com/palexandrino/GRCWeb), com a regulação brasileira (LGPD, PCI DSS, CMN 4.893) no mapa. |

E uma propriedade que poucas ferramentas têm: **somente leitura por desenho**. O GovernorWeb audita de forma independente até as ferramentas que agem no ambiente, o que é segregação de funções na prática.

## Módulos

São quatorze módulos. Treze estão na Fase 1, entregues em quatro etapas, cada uma publicada como versão. A ponte com o GRCWeb é a Fase 2.

| ID | Módulo | Requisitos principais | Etapa |
| --- | --- | --- | --- |
| M1 | Conectores e onboarding | Organizações, tenants Microsoft, domínios Google, organizações Azure DevOps e domínios AD; assistente de consentimento; teste de permissões antes da primeira coleta; status e última coleta por conector | 1a |
| M2 | Identity 360 | Pessoa unificada (por e-mail, UPN, employeeId ou vínculo manual); usuários, convidados, contas de serviço, service principals e apps; grupos; roles do Entra (ativas e elegíveis no PIM); Azure RBAC herdado; roles de admin do Google; permissões no Azure DevOps; métodos de MFA e licenças | 1a |
| M3 | Timeline de atividade | Linha do tempo única por pessoa, com filtros por fonte, ação, IP, país e aplicativo; busca por ator, alvo e período; exportação CSV/JSON; retenção própria | 1a |
| M4 | Postura de identidade | Admin sem MFA resistente a phishing, excesso de Global Admins, contas inativas com acesso, convidados antigos, autenticação legada, lacunas de Conditional Access, apps OAuth de terceiros, apps com permissões altas; **contas órfãs** (pessoa desligada ou inativa com conta ativa em outro sistema) | 1a |
| M10 | AD on-premises | Coletor leve, só leitura por LDAPS, só conexão de saída; higiene (sem login há 90+ dias, senha que nunca expira) e indicadores de exposição (grupos privilegiados, AdminSDHolder, contas com SPN, delegação irrestrita, idade da senha do krbtgt, ACLs perigosas, cobertura de LAPS) | 1b |
| M11 | Certificados e segredos | Só metadados, nunca o valor: credenciais de App Registrations, objetos do Key Vault, PATs do Azure DevOps; vencimento, dono e uso; alerta por janela de vencimento | 1b |
| M13 | Devices da pessoa | Inventário sem MDM: computadores do AD, devices do Entra, Intune (opcional), móveis, ChromeOS e endpoints do Google; dono de cada device; device parado, de pessoa desligada, sem suporte ou duplicado entre fontes | 1b |
| M12 | Detecção e score de risco | Regras no estilo Sigma sobre os eventos de cada coleta, avaliadas no coletor sem ler a timeline (viagem impossível, falhas seguidas de sucesso, rajada de MFA, novo admin, consentimento de app com permissão alta), com triagem registrada; score por pessoa explicável. Entregue na v0.3.0-alpha.1 ([deteccoes.md](deteccoes.md)). Próximo: detecções do Entra ID Protection e do Alert Center do Google | 1c |
| M8 | Drift e alertas | Diferença entre coletas, calculada no coletor dentro da transação da coleta: role privilegiada concedida ou removida, MFA removido, conta reativada ou criada, credencial nova em aplicativo. Alertas por webhook com fila na mesma transação (outbox), assinatura HMAC e corpo sem dado pessoal. Entregue na v0.3.0-alpha.2 ([mudancas.md](mudancas.md), [alertas.md](alertas.md)). Próximo: e-mail e regra de acesso condicional relaxada | 1c |
| M5 | Revisão de acesso | Campanhas por escopo com a foto das contas gravada pelo banco; decisão do ADMIN em nome próprio, sem revisar o próprio acesso; revogação é recomendação, conferida pela coleta seguinte. Entregue na v0.3.0-alpha.3 ([revisao-acesso.md](revisao-acesso.md)). Próximo: revisor designado (gestor da área) | 1c |
| M14 | Integrações de saída | Eventos e achados em OCSF; Microsoft Sentinel, syslog/CEF; ticket no Azure DevOps ou Jira. O webhook genérico entrou com os alertas na v0.3.0-alpha.2 | 1c |
| M6 | CSPM Azure | Inventário via Azure Resource Graph, regras de segurança e custo, Secure Score e Advisor, custo e forecast | 1d |
| M7 | Postura M365 e Google Workspace | Baselines CISA SCuBA e testes do Maester para Exchange, SharePoint, Teams, Power Platform e Google; módulos opcionais por licença | 1d |
| M9 | Ponte GRC | Catálogo de métricas por controle, limiares esperados, mapeamento para ISO 27001, PCI DSS, LGPD e CIS; API para o GRCWeb | Fase 2 |

Fora de escopo por enquanto: agentes de IA como identidade, AWS e GCP, e qualquer remediação automática.

## Como o "só ver" é garantido

O GovernorWeb é somente leitura em quatro camadas. Se uma falhar, as outras seguram.

1. **Permissão.** Só roles e escopos de leitura em cada tenant. Essa é a garantia real.
2. **Código.** Um cliente HTTP único (`src/lib/coleta/http-somente-leitura.ts`) com allowlist fechada de host, método, caminho e cabeçalhos. `GET` é liberado; `POST` só para endpoints de consulta (Azure Resource Graph, Cost Management query e `$batch` do Graph contendo apenas `GET`), com o corpo validado por esquema estrito e re-serializado.
3. **Lint.** Coletores não podem usar `fetch` ou `http` direto: tudo passa pelo cliente acima.
4. **Teste.** Para cada conector, um teste tenta escrever e exige que a escrita seja bloqueada.

### Modelo de acesso multi-tenant

Quem instala o GovernorWeb registra um app coletor por plataforma no próprio ambiente. Cada tenant monitorado concede a esse app só permissões de leitura. Nenhum segredo de cliente é digitado ou guardado no GovernorWeb.

| Plataforma | Mecanismo | Credencial |
| --- | --- | --- |
| Microsoft (Entra, M365, Azure) | App registration multi-tenant; o admin de cada tenant aprova o consentimento. No Azure, Reader, Security Reader e Cost Management Reader no root management group, para subscriptions novas entrarem sozinhas | Certificado ou federated credential (managed identity). Sem client secret |
| Google Workspace | Service account com domain-wide delegation e escopos `.readonly`, autorizados pelo super admin, impersonando uma conta administrativa dedicada | Workload identity federation, sem chave JSON quando possível |
| AD on-premises | Coletor leve na rede do cliente, LDAPS com conta de serviço comum, sem privilégio administrativo | Só conexão de saída (HTTPS); nenhuma porta de entrada aberta |
| Azure DevOps | Service principal com acesso de leitura (Graph, User Entitlements e Auditing) | Mesma credencial do app Microsoft |

Cada permissão entra em [docs/permissions.md](permissions.md) junto com o código que a usa, com o motivo e como revogar.

> [!IMPORTANT]
> Apesar do nome, `Exchange.ManageAsApp` só lê quando combinado com o role **Global Reader**. Isso fica documentado para quem instala, e o módulo é opcional.

## Pipeline de logs e retenção

As origens apagam os logs rápido: o sign-in do Entra some em 7 dias sem licença P1. Por isso o GovernorWeb coleta continuamente e guarda a própria cópia.

| Fonte | API | Retenção na origem |
| --- | --- | --- |
| Entra ID: sign-ins e auditoria | Microsoft Graph (`auditLogs`) | 7 dias (Free) ou 30 dias (P1/P2) |
| Unified Audit Log do M365 | Office 365 Management Activity API | 180 dias (Audit Standard) ou mais (Premium) |
| Azure Activity Log | Azure Monitor | 90 dias |
| Google Workspace | Admin SDK Reports API | 6 meses na maioria das fontes |

Requisitos do pipeline:

- **Coleta incremental** por cursor, com reprocessamento idempotente pelo ID do evento.
- **Normalização** para um esquema comum baseado em [OCSF](https://ocsf.io): ator, alvo, ação, resultado, IP, geolocalização, aplicativo, fonte e evento bruto.
- **Resolução de ator:** cada evento é ligado à pessoa unificada, inclusive quando o ator é um service principal ou app OAuth.
- **Retenção configurável** por fonte, com partição mensal, índices BRIN por tempo e expurgo automático.
- **Alerta de lacuna:** se uma fonte ficar sem coleta por mais tempo que a margem de retenção, o painel avisa antes de perder dado.

> [!NOTE]
> Em tenant Entra Free, a janela de 7 dias exige coleta pelo menos diária. Histórico anterior à instalação não é recuperável.

## Arquitetura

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

São dois processos com responsabilidades separadas:

- **Coletores:** os únicos com credencial para os tenants. Rodam como processo separado, pegam coletas de uma fila em tabela própria (`FOR UPDATE SKIP LOCKED`, com RLS) e gravam no banco com a role própria `governorweb_coletor`.
- **Painel web:** lê os dados coletados com a role `governorweb_app` e nunca fala com os tenants. Grava só o que é dele: conectores, fila de coletas, membros, MFA, retenção, tokens e o vínculo manual conta → pessoa.

Cada processo tem a própria role no PostgreSQL (issue #52, ameaça T43), as duas sem BYPASSRLS e sob as mesmas policies de RLS. A web não grava dados coletados nem executa as funções do coletor (fila, retenção, heartbeat, âncora); o coletor não lê MFA, sessões nem tokens e não altera membros, autorizações nem a configuração dos conectores. O coletor recusa partir com outra role.

### Fluxo de uma coleta (v0.1)

```mermaid
sequenceDiagram
    autonumber
    actor Admin
    participant Web as Painel web
    participant DB as PostgreSQL (RLS)
    participant Col as Coletor
    participant IdP as Token (Entra ou Google)
    participant API as Graph ou Admin SDK

    Admin->>Web: Coletar agora (ou Testar acesso)
    Web->>DB: INSERT coleta (PENDENTE, modo) + auditoria
    loop a cada 15 s
        Col->>DB: coleta_reivindicar() — SKIP LOCKED, 1 por conector
    end
    Col->>IdP: client assertion assinada (certificado) ou JWT da service account
    IdP-->>Col: token de acesso só leitura
    Col->>API: GET pela allowlist (paginado; no teste, uma leitura só)
    API-->>Col: usuários, grupos, roles, MFA, licenças, logins, auditoria
    Note over Col: leitura da fonte FORA da transação
    Col->>DB: uma transação: lock do conector, snapshot, unificação,<br/>postura, retenção, CONCLUIDA, auditoria
    Col->>DB: coletor_heartbeat() a cada 30 s (independente da coleta)
    Web->>DB: telas leem com o contexto da organização (RLS)
```

### Onde fica cada segredo

```mermaid
flowchart TB
    subgraph Navegador["Fronteira 1 — navegador do operador"]
        OPN["Sessão JWT cifrada<br/>(cookie httpOnly)"]
    end
    subgraph Web["Processo web"]
        W["NEXTAUTH_SECRET · chave do TOTP<br/>client ID público (link de consentimento)"]
    end
    subgraph Coletor["Processo coletor"]
        C["Certificado do app multi-tenant<br/>chave da service account do Google (até a federação)"]
    end
    subgraph Banco["Fronteira 2 — PostgreSQL"]
        B["Sem segredo de cliente<br/>RLS FORCE · roles da web e do coletor separadas, sem BYPASSRLS<br/>auditoria com hash encadeado"]
    end
    subgraph Fontes["Fronteira 3 — tenants monitorados"]
        F["Permissões só de leitura<br/>consentidas pelo admin de cada tenant"]
    end
    OPN --> W
    W --> B
    C --> B
    C -->|"GET pela allowlist"| F
```

As chaves dos tenants ficam só no `.env.coletor` ou, no Azure, em segredos do Key Vault que só a identidade gerenciada do coletor pode ler (acesso atribuído por segredo, conferido no CI por `scripts/verificar-infra.mjs`). Elas nunca chegam ao processo web (ameaça T30 no [modelo de ameaças](threat-model.md)).

| Camada | Escolha | Por quê |
| --- | --- | --- |
| Web | Next.js (App Router), TypeScript estrito, Tailwind, NextAuth, Zod | Mesmo padrão do GRCWeb |
| Coletores | Node.js/TypeScript; clientes enxutos de token, Graph e Admin SDK sobre o cliente HTTP somente leitura | Um runtime só e nenhum caminho de rede fora da allowlist |
| Fila | Tabela própria no PostgreSQL (`SKIP LOCKED`) | Menos peças e nenhum privilégio extra para a aplicação |
| Banco | PostgreSQL 16, Prisma 7, RLS com FORCE, partição mensal dos eventos | Isolamento e volume de logs |
| Regras | Declarativas: baselines CISA SCuBA e testes do Maester (postura); estilo Sigma sobre a timeline (detecção) | Auditáveis e reaproveitáveis |
| M365 avançado | Container PowerShell opcional (Exchange e Teams), desligado por padrão | Só liga quem precisa |
| Implantação | Docker Compose local; Bicep para Azure Container Apps ou App Service | Roda em qualquer lugar, com referência pronta no Azure |
| CI | GitHub Actions: lint, testes, CodeQL, Semgrep, gitleaks, OSV-Scanner, Trivy, SBOM, Scorecard | Segurança visível |

### Implantação de referência no Azure

```mermaid
flowchart TB
    U["👤 Operador<br/>(faixas de IP permitidas)"] -->|HTTPS| APP

    subgraph VNet["VNet privada"]
        subgraph SA["sub-rede aplicacao"]
            APP["Container Apps ou Web App<br/>identidade gerenciada"]
        end
        subgraph SB["sub-rede banco · NSG"]
            PG[("PostgreSQL Flexible Server<br/>sem acesso público · TLS 1.2+")]
        end
        subgraph SE["sub-rede endpoints · NSG"]
            KV["Key Vault<br/>endpoint privado · RBAC"]
        end
        subgraph SM["sub-rede migracao"]
            ACI["Container Instance<br/>migração e bootstrap<br/>(apagado ao fim)"]
        end
    end

    APP -->|5432| PG
    APP -->|443| KV
    ACI -->|5432| PG
    APP --> NAT["NAT Gateway<br/>IP de saída fixo"]
    ACI --> NAT
    NAT --> NET["Entra ID e APIs dos tenants"]
    LA["Log Analytics"] -.- APP
    LA -.- PG
    LA -.- KV
```

Detalhes e passo a passo em [docs/implantacao-azure.md](implantacao-azure.md).

## Requisitos não funcionais

| ID | Requisito | Critério de aceite |
| --- | --- | --- |
| RNF-01 | Isolamento entre organizações | RLS com FORCE em todas as tabelas de dados; teste automatizado de vazamento entre organizações |
| RNF-02 | Credenciais dos conectores fora do banco | Certificado ou federated credential; nenhuma chave em texto no banco ou em `.env` versionado |
| RNF-03 | Criptografia de campos sensíveis | AES-256-GCM, com chave mestra em Key Vault ou arquivo protegido |
| RNF-04 | Log de auditoria íntegro | Append-only com hash encadeado sobre o conteúdo do evento; verificação da cadeia |
| RNF-05 | Privacidade (LGPD) | Logs de atividade são dado pessoal: retenção configurável, acesso à timeline registrado e restrito ao perfil autorizado |
| RNF-06 | Instalação simples | `docker compose` local e script único para o Azure |
| RNF-07 | Escala de referência | 5 tenants, 10 mil identidades e 1 milhão de eventos por mês num servidor de 4 vCPU e 8 GB |
| RNF-08 | Resiliência da coleta | Retry com backoff, respeito a throttling (429 e `Retry-After`), retomada pelo cursor |
| RNF-09 | Cadeia de suprimentos | SBOM, Dependabot, CodeQL e varredura de imagem no CI; Actions fixadas por SHA |
| RNF-10 | Hardening do app | CSP com nonce, cookies seguros, rate limit, MFA obrigatório, sessão curta; OWASP ASVS nível 2 como referência |

## Integração com o GRCWeb (Fase 2)

O GovernorWeb mede e o GRCWeb julga. Cada métrica coletada vira evidência automática de um controle, e um desvio do valor esperado abre um achado no GRCWeb.

- O GovernorWeb publica um **catálogo de métricas versionado** (`gw-metricas-v1`, desde a v0.2.0-alpha.8), por exemplo `identity.admins_without_mfa`, `identity.inactive_accounts_90d`, `identity.inactive_guests_90d`. Contrato completo em [api-metricas.md](api-metricas.md).
- Cada métrica traz valor, data da coleta, escopo (organização, tenant, subscription), detalhe exportável e hash do snapshot.
- O GRCWeb guarda o mapeamento métrica → controle e o limiar esperado. Exemplo: ISO 27001 A.5.18 e PCI DSS 8.4 → `admins_without_mfa = 0`.
- A integração é uma API REST com token só leitura que o GRCWeb consulta (`GET /api/v1/metricas`). Só agregados: nenhum dado de pessoa sai pela ponte. O GovernorWeb funciona sem o GRCWeb.

Quando um controle no GRCWeb diz "conforme" e a métrica do GovernorWeb diz o contrário, a divergência aparece dos dois lados.

## Riscos conhecidos

| Risco | Impacto | Mitigação |
| --- | --- | --- |
| Volume de logs maior que o PostgreSQL aguenta numa máquina pequena | Coleta lenta e painel travado | Partição mensal e índices BRIN por tempo; TimescaleDB ou ClickHouse como opção futura |
| M365 completo exige PowerShell (Exchange e Teams) | Segundo runtime no projeto | Módulo opcional, em container separado |
| Domain-wide delegation e `Exchange.ManageAsApp` parecem poderosos | Resistência de quem instala | Escopos `.readonly`, conta dedicada e tabela pública de justificativas |
| Recursos dependem da licença do tenant (P1/P2, E5) | Telas vazias e confusão | O conector detecta a licença e mostra o que está indisponível e por quê |
| Reaproveitar regras de terceiros (SCuBA, Maester) | Conflito de licença | Confirmar compatibilidade com MIT e manter os avisos de origem |

## Referências

- [Retenção de dados do Microsoft Entra](https://learn.microsoft.com/entra/identity/monitoring-health/reference-reports-data-retention)
- [Microsoft Purview Audit](https://learn.microsoft.com/purview/audit-solutions-overview)
- [Retenção de dados do Google Workspace](https://support.google.com/a/answer/7061566)
- [CISA SCuBA (ScubaGear e ScubaGoggles)](https://www.cisa.gov/resources-tools/services/secure-cloud-business-applications-scuba-project)
- [Maester](https://maester.dev)
- [OCSF](https://ocsf.io)
- [Sigma](https://sigmahq.io)
