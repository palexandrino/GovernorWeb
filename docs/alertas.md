# Alertas por webhook

O coletor avisa um endereço HTTPS do cliente (Teams, Slack, n8n, Logic Apps, SOAR ou um receptor próprio) quando uma coleta gera uma **detecção** ([deteccoes.md](deteccoes.md)) ou uma **mudança** ([mudancas.md](mudancas.md)) com severidade igual ou maior que a mínima configurada.

O alerta **não carrega dado pessoal**: diz o que aconteceu (categoria e severidade) e traz um link para a tela, onde valem o login, o MFA e a permissão de timeline. Login, nome, IP e país nunca saem no corpo.

## Configuração

Variáveis do coletor (nunca do banco nem da web):

| Variável | Obrigatória | Para quê |
| --- | --- | --- |
| `GW_ALERTA_WEBHOOK_URL` | Para ligar | Endereço que recebe o POST. Só `https://` (em desenvolvimento, `http://localhost`), sem usuário e senha na URL e sem `#` |
| `GW_ALERTA_WEBHOOK_SEGREDO` | Recomendada | Chave da assinatura HMAC-SHA256, com no mínimo 32 caracteres (`openssl rand -hex 32`) |
| `GW_ALERTA_SEVERIDADE_MINIMA` | Não | `BAIXA`, `MEDIA`, `ALTA` (padrão) ou `CRITICA` |
| `GW_URL_PUBLICA` | Não | Endereço público da web, para montar o link. No Azure, o Bicep preenche com o FQDN da web |

Sem `GW_ALERTA_WEBHOOK_URL`, os alertas ficam desligados e nada é enfileirado. Configuração inválida impede o coletor de partir, com o motivo no log. No log de partida aparece só o host do webhook, porque o caminho pode carregar um token (o do Teams e o do Slack carregam).

No Azure, URL e segredo ficam no Key Vault (`gw-alerta-webhook-url` e `gw-alerta-webhook-segredo`) e só o coletor os lê. Ver [implantacao-azure.md](implantacao-azure.md).

## Entrega

- **Fila na mesma transação (outbox).** O alerta é gravado na tabela `alerta_saida` junto com a detecção ou a mudança. Se a coleta falhar, não há alerta de algo que não foi gravado. Se o envio falhar, o alerta não se perde.
- **Envio fora da transação**, logo depois do commit da coleta e, independente de coleta, a cada minuto no laço do coletor. Uma coleta que passa a falhar (por exemplo, porque o atacante revogou o consentimento do app) ou um agendamento de 24 horas não seguram o alerta nem a nova tentativa.
- **Os mais graves primeiro**, em lotes de 20 por organização: um alerta crítico não espera atrás de uma rajada de alertas antigos.
- **Orçamento de 30 segundos por rodada.** No primeiro "tempo esgotado" a rodada para e o resto volta para a fila: um receptor que não responde não trava o coletor.
- **Novas tentativas** em 5, 10, 20 e 40 minutos (teto de 6 horas). Depois de 5 tentativas o alerta fica como `FALHOU`. O estado aparece em **Configurações → Alertas por webhook**.
- **Um alerta por detecção ou mudança** (índice único), reivindicado com `FOR UPDATE SKIP LOCKED` e uma reserva de 10 minutos: dois coletores não enviam o mesmo alerta.
- **Pelo menos uma vez.** Se o processo cair entre o envio e a gravação do resultado, o alerta sai de novo depois da reserva, com o mesmo `x-governorweb-id`. O receptor deve descartar o id repetido.
- Os alertas são apagados depois de 90 dias.

## Corpo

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

## Cabeçalhos e assinatura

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

## O que o cliente HTTP dos alertas faz e não faz

- Fala só com a URL configurada. Nenhum dado coletado decide o destino.
- Só `POST`, sem seguir redirecionamento (3xx conta como falha), com limite de 10 segundos.
- Não lê o corpo da resposta. Só o status e um motivo curto (`HTTP 500`, `tempo esgotado`) ficam gravados.
- É separado do cliente dos tenants, que continua somente leitura. O webhook é um destino do próprio cliente, não um tenant monitorado (exceção E9 em [security-exceptions.md](security-exceptions.md)).

## Limites conhecidos

- **Um webhook por implantação.** Numa instância com várias organizações, os alertas de todas vão para o mesmo endereço (cada um com o id da organização e sem dado pessoal). Configuração por organização, com segredo próprio no Key Vault, está no backlog.
- O alerta sai a partir do coletor. Com o coletor parado, nada sai (o painel mostra "coletor sem sinal").

## Próximos passos

E-mail, Microsoft Sentinel e syslog/CEF (M14) e alerta de constatação de postura nova.
