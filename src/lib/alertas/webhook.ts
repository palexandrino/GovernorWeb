/**
 * Único cliente HTTP dos alertas. Fala só com a URL configurada (nunca outra), só faz POST, não segue
 * redirecionamento, tem limite de tempo e não lê o corpo da resposta. É separado do cliente dos
 * tenants (http-somente-leitura.ts), que continua só leitura: o webhook é do próprio cliente.
 */
import type { ConfigAlertas } from "./config";
import { assinar } from "./montar";

const TEMPO_LIMITE_MS = 10_000;

export interface ResultadoEnvio {
  ok: boolean;
  /** Motivo curto da falha (status ou tipo de erro), sem o conteúdo da resposta. */
  erro: string | null;
}

export function criarClienteWebhook(config: ConfigAlertas, fetchImpl?: typeof fetch) {
  // eslint-disable-next-line no-restricted-globals -- único cliente HTTP dos alertas, só para a URL configurada (ver acima)
  const enviarHttp = fetchImpl ?? fetch;
  const destino = config.url.toString();

  return async function enviar(corpo: string, idAlerta: string, agora = new Date()): Promise<ResultadoEnvio> {
    const timestamp = Math.floor(agora.getTime() / 1000);
    const cabecalhos: Record<string, string> = {
      "content-type": "application/json",
      "user-agent": "GovernorWeb-Alertas/1",
      "x-governorweb-id": idAlerta,
      "x-governorweb-timestamp": String(timestamp),
    };
    if (config.segredo) cabecalhos["x-governorweb-assinatura"] = `sha256=${assinar(corpo, config.segredo, timestamp)}`;
    try {
      const resposta = await enviarHttp(destino, { method: "POST", headers: cabecalhos, body: corpo, redirect: "manual", signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
      // Descarta o corpo sem ler: nada da resposta é guardado.
      await resposta.body?.cancel().catch(() => undefined);
      if (resposta.status >= 200 && resposta.status < 300) return { ok: true, erro: null };
      if (resposta.status >= 300 && resposta.status < 400) return { ok: false, erro: `redirecionamento recusado (HTTP ${resposta.status})` };
      return { ok: false, erro: `HTTP ${resposta.status}` };
    } catch (e) {
      const nome = e instanceof Error ? e.name : "erro";
      return { ok: false, erro: nome === "TimeoutError" || nome === "AbortError" ? "tempo esgotado" : `falha de rede (${nome})` };
    }
  };
}
