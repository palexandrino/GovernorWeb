# Alertas e integrações de saída

O coletor avisa quando uma coleta gera uma **detecção** ([deteccoes.md](deteccoes.md)) ou uma **mudança** ([mudancas.md](mudancas.md)) com severidade igual ou maior que a mínima configurada. Seis canais, que podem ser ligados juntos:

| Canal | Para quê | Desde |
| --- | --- | --- |
| **Webhook** | Teams, Slack, n8n, Logic Apps, SOAR ou um receptor próprio (POST JSON assinado) | v0.3.0-alpha.2 |
| **E-mail** | Caixa do SOC ou da equipe de segurança (SMTP com TLS obrigatório) | v0.3.0-alpha.5 |
| **Microsoft Sentinel** | Tabela `GovernorWebAlertas_CL` no workspace do Sentinel (Logs Ingestion API, identidade gerenciada, sem chave) | v0.3.0-alpha.5 |
| **Syslog (CEF)** | QRadar, Splunk, Wazuh, ArcSight ou o conector CEF do Sentinel (RFC 5424 sobre TLS, porta 6514) | v0.3.0-alpha.5 |
| **Jira** | Chamado no Jira Cloud | v0.3.0-alpha.5 |
| **ServiceNow** | Incidente no ServiceNow | v0.3.0-alpha.5 |

O alerta **não carrega dado pessoal** em nenhum canal: diz o que aconteceu (categoria e severidade), traz o id do alerta e um link para a tela, onde valem o login, o MFA e a permissão de timeline. Login, nome, IP e país nunca saem.

Nenhuma remediação automática: o chamado e o alerta avisam; quem age é o processo do cliente (regra nº 7).

## Configuração

Tudo vem do ambiente do coletor, nunca do banco nem da web. Cada canal liga quando a variável principal dele existe. Configuração inválida impede o coletor de partir, com o motivo no log. No log de partida aparecem só o canal, o host e a severidade de cada canal (caminho, usuário e segredo ficam de fora).

### Comuns

| Variável | Para quê |
| --- | --- |
| `GW_ALERTA_SEVERIDADE_MINIMA` | `BAIXA`, `MEDIA`, `ALTA` (padrão) ou `CRITICA`. Vale para os canais sem a própria |
| `GW_ALERTA_<CANAL>_SEVERIDADE_MINIMA` | Severidade própria do canal (`WEBHOOK`, `EMAIL`, `SENTINEL`, `SYSLOG`, `JIRA`, `SERVICENOW`). Ex.: Sentinel a partir de `MEDIA` e Jira só `CRITICA` |
| `GW_URL_PUBLICA` | Endereço público da web, para montar o link. No Azure, o Bicep preenche com o FQDN da web |

### Webhook

| Variável | Obrigatória | Para quê |
| --- | --- | --- |
| `GW_ALERTA_WEBHOOK_URL` | Para ligar | Endereço que recebe o POST. Só `https://` (em desenvolvimento, `http://localhost`), sem usuário e senha na URL e sem `#` |
| `GW_ALERTA_WEBHOOK_SEGREDO` | Recomendada | Chave da assinatura HMAC-SHA256, com no mínimo 32 caracteres (`openssl rand -hex 32`) |

### E-mail

| Variável | Obrigatória | Para quê |
| --- | --- | --- |
| `GW_ALERTA_EMAIL_SMTP_HOST` | Para ligar | Servidor SMTP (ex.: `smtp.office365.com`) |
| `GW_ALERTA_EMAIL_SMTP_PORTA` | Não | `587` (padrão, STARTTLS exigido) ou `465` (TLS direto) |
| `GW_ALERTA_EMAIL_SMTP_USUARIO` e `GW_ALERTA_EMAIL_SMTP_SENHA` | Juntas ou nenhuma | Autenticação SMTP. A senha fica no Key Vault (`gw-alerta-email-senha`) |
| `GW_ALERTA_EMAIL_DE` | Sim | Remetente (só o endereço, sem nome) |
| `GW_ALERTA_EMAIL_PARA` | Sim | Até 20 destinatários, separados por vírgula ou ponto e vírgula |
| `GW_ALERTA_EMAIL_SMTP_SEM_TLS` | Não | `1` só para servidor local fora de produção (Mailpit, MailHog), e sem autenticação |

TLS 1.2 ou mais novo, certificado conferido, limite de 10 segundos em cada etapa. Texto puro (sem HTML e sem anexo); o assunto é o título do alerta e o cabeçalho `X-GovernorWeb-Id` leva o id. No Microsoft 365, use uma caixa de serviço com **SMTP AUTH** habilitado só para ela.

### Microsoft Sentinel

| Variável | Obrigatória | Para quê |
| --- | --- | --- |
| `GW_ALERTA_SENTINEL_ENDPOINT` | Para ligar | Endpoint de ingestão da DCE (ou da DCR): `https://<nome>.<região>.ingest.monitor.azure.com`. Outro host é recusado |
| `GW_ALERTA_SENTINEL_DCR_ID` | Sim | Id imutável da DCR (`dcr-` + 32 hexadecimais) |
| `GW_ALERTA_SENTINEL_STREAM` | Não | Padrão `Custom-GovernorWebAlertas_CL` |
| `GW_AZURE_CLIENT_ID` | No Azure | Client ID da identidade gerenciada do coletor (o Bicep preenche) |

Sem chave de workspace e sem segredo: o coletor pede um token para `https://monitor.azure.com` à própria identidade gerenciada, que tem só o papel *Monitoring Metrics Publisher* na DCR dos alertas. No Azure, o Bicep cria a tabela, a DCE, a DCR e o papel com `GW_ALERTA_SENTINEL=1` (ver [implantacao-azure.md](implantacao-azure.md)).

Colunas da tabela: `TimeGenerated`, `AlertaId`, `OrganizacaoId`, `Origem`, `Categoria`, `Titulo`, `Severidade`, `CriadoEm`, `Link`. Uma regra analítica de exemplo:

```kusto
GovernorWebAlertas_CL
| summarize arg_max(TimeGenerated, *) by AlertaId   // a entrega é "pelo menos uma vez"
| where Severidade in ("ALTA", "CRITICA")
| project CriadoEm, Severidade, Titulo, Categoria, Link
```

### Syslog (CEF sobre TLS)

| Variável | Obrigatória | Para quê |
| --- | --- | --- |
| `GW_ALERTA_SYSLOG_HOST` | Para ligar | Nome ou IP do receptor |
| `GW_ALERTA_SYSLOG_PORTA` | Não | Padrão `6514` |
| `GW_ALERTA_SYSLOG_CA_PEM` | Não | CA que assina o certificado do receptor (PEM; `\n` vira quebra de linha). Sem ela, vale a cadeia pública |
| `GW_ALERTA_SYSLOG_NOME_SERVIDOR` | Não | Nome conferido no certificado quando o host é um IP |

Só TLS (RFC 5425), com certificado conferido: UDP ou TCP sem criptografia permitiriam ler e forjar o aviso. O alerta só conta como entregue quando a conexão fecha sem erro (no TLS 1.3, a recusa do receptor chega depois do envio). Receptor que exige certificado de cliente (mTLS) ainda não é suportado: o envio falha, com o motivo na tela. Uma conexão por alerta, enquadramento por contagem de octetos, facility 10 (*authpriv*) e severidade syslog pela do alerta (crítica 2, alta 3, média 4, baixa 5). Exemplo de mensagem:

```
<83>1 2027-01-05T10:00:00.000Z governorweb GovernorWeb - alerta - CEF:0|P.Alexandrino|GovernorWeb|0.3.0-alpha.5|DETECCAO:VIAGEM_IMPOSSIVEL|Viagem impossível|8|rt=1799143200000 externalId=3d0c1f4e-… cat=DETECCAO cs1Label=organizacao cs1=2feaf508-… cs2Label=categoria cs2=VIAGEM_IMPOSSIVEL cs3Label=severidade cs3=ALTA request=https://…/deteccoes?regra\=VIAGEM_IMPOSSIVEL
```

No Sentinel, esse formato chega pelo conector **Common Event Format (CEF) via AMA** (tabela `CommonSecurityLog`). Se o Sentinel for o destino, o canal próprio acima é mais simples.

### Jira

| Variável | Obrigatória | Para quê |
| --- | --- | --- |
| `GW_ALERTA_JIRA_URL` | Para ligar | Endereço base do Jira Cloud (`https://empresa.atlassian.net`), sem caminho |
| `GW_ALERTA_JIRA_EMAIL` | Sim | Conta de integração |
| `GW_ALERTA_JIRA_TOKEN` | Sim | Token de API dessa conta (Key Vault: `gw-alerta-jira-token`) |
| `GW_ALERTA_JIRA_PROJETO` | Sim | Chave do projeto (ex.: `SEG`) |
| `GW_ALERTA_JIRA_TIPO` | Não | Tipo do chamado (padrão `Task`) |

O chamado leva o título como resumo, a descrição do alerta e os rótulos `governorweb`, `gw-alerta-<id>` e `severidade-<nível>`. Dê à conta de integração só a permissão de criar e procurar chamados no projeto.

### ServiceNow

| Variável | Obrigatória | Para quê |
| --- | --- | --- |
| `GW_ALERTA_SERVICENOW_URL` | Para ligar | Endereço base da instância (`https://empresa.service-now.com`), sem caminho |
| `GW_ALERTA_SERVICENOW_USUARIO` | Sim | Usuário de integração |
| `GW_ALERTA_SERVICENOW_SENHA` | Sim | Senha desse usuário (Key Vault: `gw-alerta-servicenow-senha`) |
| `GW_ALERTA_SERVICENOW_GRUPO` | Não | Grupo de atribuição, pelo nome ou `sys_id` |

O incidente leva o título, a descrição, `correlation_id` = id do alerta, `correlation_display` = GovernorWeb, e urgência e impacto pela severidade (crítica 1/1, alta 1/2, média 2/2, baixa 3/3; a prioridade sai da matriz da instância). O grupo informado pelo nome é resolvido uma vez para o `sys_id` (tabela `sys_user_group`). Dê ao usuário só `itil` (ou um papel próprio com **leitura** e criação em `incident` e leitura em `sys_user_group`): sem leitura, a consulta volta vazia (a ACL filtra sem erro) e cada nova tentativa abriria outro incidente.

## Entrega

- **Fila na mesma transação (outbox).** O alerta é gravado na tabela `alerta_saida` junto com a detecção ou a mudança, **uma linha por canal**. Se a coleta falhar, não há alerta de algo que não foi gravado. Se o envio falhar, o alerta não se perde.
- **Cada canal com fila, orçamento e tentativas próprios.** O SIEM fora do ar não segura o e-mail nem o chamado.
- **Envio fora da transação**, logo depois do commit da coleta e, independente de coleta, a cada minuto no laço do coletor. Uma coleta que passa a falhar (por exemplo, porque o atacante revogou o consentimento do app) ou um agendamento de 24 horas não seguram o alerta nem a nova tentativa.
- **Os mais graves primeiro**, em lotes de 20 por organização e canal.
- **Orçamento de 30 segundos por organização e canal, e de 60 segundos para a rodada inteira.** A entrega não segura o laço de coleta.
- **Disjuntor por canal.** No primeiro "tempo esgotado", aquele canal sai da rodada para todas as organizações e o resto volta para a fila: um Jira inacessível não custa 30 segundos em cada organização nem atrasa o e-mail.
- **Tempos limite absolutos**, não só de inatividade: um receptor que responde um byte por vez não segura a entrega (10 s no HTTP e no syslog, 30 s no envio inteiro do e-mail).
- **Novas tentativas** em 5, 10, 20 e 40 minutos (teto de 6 horas). Depois de 5 tentativas o alerta fica como `FALHOU`. O estado de cada canal aparece em **Configurações → Alertas e integrações de saída**.
- **Um alerta por detecção ou mudança em cada canal** (índice único), reivindicado com `FOR UPDATE SKIP LOCKED` e uma reserva de 10 minutos: dois coletores não enviam o mesmo alerta.
- **Pelo menos uma vez.** Se o processo cair entre o envio e a gravação do resultado, o alerta sai de novo depois da reserva, com o mesmo id (cabeçalho `x-governorweb-id` no webhook, `X-GovernorWeb-Id` no e-mail, `AlertaId` no Sentinel, `externalId` no CEF). Nos chamados, o próprio GovernorWeb procura antes de abrir (rótulo `gw-alerta-<id>` no Jira, `correlation_id` no ServiceNow) e não abre o segundo.
- **Pendência com mais de 24 horas expira** (vira `FALHOU` com o motivo) em vez de sair: um canal religado semanas depois não despeja alertas velhos nem abre chamados obsoletos.
- Canal desligado na configuração: as linhas dele ficam paradas na fila, sem acordar a entrega, e a tela avisa quantas estão paradas há mais de 24 horas.
- Os alertas são apagados depois de 90 dias.

## Webhook: corpo e assinatura

### Corpo

```json
{
  "tipo": "governorweb.alerta",
  "versao": 1,
  "id": "3d0c1f4e-…",
  "organizacao": "2feaf508-…",
  "origem": "DETECCAO",
  "categoria": "VIAGEM_IMPOSSIVEL",
  "titulo": "Viagem impossível",
  "severidade": "ALTA",
  "criadoEm": "2026-12-31T14:02:11.000Z",
  "link": "https://governorweb.exemplo.com/deteccoes?regra=VIAGEM_IMPOSSIVEL",
  "text": "[GovernorWeb] Detecção ALTA: Viagem impossível. Detalhes: https://…"
}
```

`origem` é `DETECCAO` ou `MUDANCA`. `categoria` é a regra da detecção ou o tipo da mudança. O campo `text` é o que o Teams (fluxo "Post to a channel when a webhook request is received") e o Slack (Incoming Webhook) mostram direto.

### Cabeçalhos e assinatura

| Cabeçalho | Conteúdo |
| --- | --- |
| `x-governorweb-id` | Id do alerta (o mesmo em todas as tentativas) |
| `x-governorweb-timestamp` | Segundos desde 1970 (UTC) |
| `x-governorweb-assinatura` | `sha256=<hex>`, só com segredo configurado |

A assinatura é o HMAC-SHA256 de `<timestamp>.<corpo>` com o segredo. O receptor deve recalcular, comparar em tempo constante e recusar timestamp com mais de 5 minutos de diferença:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function alertaValido(corpo, cabecalhos, segredo) {
  const ts = Number(cabecalhos["x-governorweb-timestamp"]);
  if (!Number.isInteger(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const esperado = Buffer.from(`sha256=${createHmac("sha256", segredo).update(`${ts}.${corpo}`).digest("hex")}`);
  const recebido = Buffer.from(String(cabecalhos["x-governorweb-assinatura"] ?? ""));
  return recebido.length === esperado.length && timingSafeEqual(recebido, esperado);
}
```

Teams e Slack não conferem assinatura: nesses casos o segredo é a própria URL. Trate-a como credencial.

## O que os clientes de saída fazem e não fazem

- Falam só com o destino configurado na partida. Nenhum dado coletado decide o destino, e um caminho montado que saia da origem configurada é recusado antes de ir para a rede.
- HTTP: só `POST` (e o `GET` de consulta dos chamados), sem seguir redirecionamento (3xx conta como falha), com limite de 10 segundos. A resposta só é lida na consulta dos chamados, com teto de 64 KB; nas outras, é descartada. Só o status e um motivo curto (`HTTP 500`, `SMTP 550`, `tempo esgotado`) ficam gravados, nunca o conteúdo da resposta.
- SMTP e syslog: TLS 1.2 ou mais novo com certificado conferido, limite de 10 segundos.
- São separados do cliente dos tenants, que continua somente leitura. Os destinos são do próprio cliente, não tenants monitorados (exceção E9 em [security-exceptions.md](security-exceptions.md)). O ESLint proíbe `fetch`, `node:tls` e `nodemailer` no código de coleta, fora desses clientes.

## Limites conhecidos

- **Uma configuração por implantação.** Numa instância com várias organizações, os alertas de todas vão para os mesmos destinos (cada um com o id da organização e sem dado pessoal). Configuração por organização, com segredos próprios no Key Vault, está no backlog.
- O alerta sai a partir do coletor. Com o coletor parado, nada sai (o painel mostra "coletor sem sinal").
- Syslog sobre TLS não tem confirmação de aplicação: "enviado" quer dizer que o receptor aceitou a conexão, recebeu os bytes e a fechou sem erro. A mensagem vai em UTF-8 sem BOM (os receptores de CEF mais comuns não esperam o BOM da RFC 5424); um receptor que exija o BOM mostra os acentos errados.
- No Jira, a busca usa um índice com consistência eventual: se a resposta da criação se perder e a nova tentativa vier antes de o índice atualizar, pode sair um chamado repetido (a espera de 5 minutos costuma bastar).
- Jira só na versão Cloud (API v3). Jira Data Center e outros sistemas de chamado entram pelo webhook, com um fluxo no n8n ou no Logic Apps.
- Sentinel só no Azure público.

## Próximos passos

Configuração por organização e alerta de constatação de postura nova.
