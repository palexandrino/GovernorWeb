/**
 * Canal WEBHOOK: POST JSON na URL configurada, com assinatura HMAC-SHA256 e sem ler a resposta.
 */
import type { CanalWebhook } from "./config";
import { criarClienteSaida, type ResultadoEnvio } from "./http-saida";
import { assinar, montarCorpo, type AlertaParaEnvio } from "./montar";

export type { ResultadoEnvio } from "./http-saida";

export function criarClienteWebhook(canal: CanalWebhook, urlPublica: string | null, fetchImpl?: typeof fetch) {
  const requisitar = criarClienteSaida(canal.url, fetchImpl);

  return async function enviar(alerta: AlertaParaEnvio, agora = new Date()): Promise<ResultadoEnvio> {
    const corpo = montarCorpo(alerta, urlPublica);
    const timestamp = Math.floor(agora.getTime() / 1000);
    const cabecalhos: Record<string, string> = {
      "content-type": "application/json",
      "x-governorweb-id": alerta.id,
      "x-governorweb-timestamp": String(timestamp),
    };
    if (canal.segredo) cabecalhos["x-governorweb-assinatura"] = `sha256=${assinar(corpo, canal.segredo, timestamp)}`;
    const r = await requisitar(canal.url, { metodo: "POST", cabecalhos, corpo });
    return { ok: r.ok, erro: r.erro, tempoEsgotado: r.tempoEsgotado };
  };
}
