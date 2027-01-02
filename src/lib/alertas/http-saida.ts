/**
 * Único cliente HTTP das integrações de saída (webhook, Sentinel, Jira, ServiceNow). Exceção E9
 * (docs/security-exceptions.md): avisar é escrever, mas no destino do próprio cliente, nunca num
 * tenant monitorado, que continua atrás de http-somente-leitura.ts.
 *
 * Fala só com a origem fixada na criação (lida do ambiente na partida), só GET e POST, não segue
 * redirecionamento, tem limite de tempo e só lê a resposta quando pedido, com teto de tamanho.
 */

const TEMPO_LIMITE_MS = 10_000;
const MAX_RESPOSTA = 64 * 1024;

export interface ResultadoEnvio {
  ok: boolean;
  /** Motivo curto da falha (status ou tipo de erro), sem o conteúdo da resposta. */
  erro: string | null;
  /** O destino não respondeu a tempo: a rodada para de insistir neste canal (disjuntor). */
  tempoEsgotado?: boolean;
}

export interface RespostaHttp extends ResultadoEnvio {
  status: number;
  /** Corpo JSON, só quando `lerJson` e a resposta couber no teto. */
  json?: unknown;
}

export interface Requisicao {
  metodo: "GET" | "POST";
  cabecalhos: Record<string, string>;
  corpo?: string;
  lerJson?: boolean;
}

export function motivoDaExcecao(e: unknown): Pick<ResultadoEnvio, "erro" | "tempoEsgotado"> {
  const nome = e instanceof Error ? e.name : "erro";
  return nome === "TimeoutError" || nome === "AbortError" ? { erro: "tempo esgotado", tempoEsgotado: true } : { erro: `falha de rede (${nome})` };
}

async function lerLimitado(resposta: Response): Promise<unknown> {
  const leitor = resposta.body?.getReader();
  if (!leitor) return undefined;
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPOSTA) {
      await leitor.cancel().catch(() => undefined);
      return undefined;
    }
    partes.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(partes).toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

export function criarClienteSaida(origem: URL, fetchImpl?: typeof fetch) {
  // eslint-disable-next-line no-restricted-globals -- único cliente HTTP das saídas, preso à origem configurada (ver acima)
  const enviarHttp = fetchImpl ?? fetch;
  const base = origem.origin;

  return async function requisitar(url: URL, r: Requisicao): Promise<RespostaHttp> {
    // Nenhum caminho montado aqui sai da origem configurada.
    if (url.origin !== base) return { ok: false, status: 0, erro: "destino fora da origem configurada" };
    try {
      const resposta = await enviarHttp(url.toString(), {
        method: r.metodo,
        headers: { "user-agent": "GovernorWeb-Alertas/1", ...r.cabecalhos },
        body: r.corpo,
        redirect: "manual",
        signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
      });
      const sucesso = resposta.status >= 200 && resposta.status < 300;
      const json = sucesso && r.lerJson ? await lerLimitado(resposta) : undefined;
      // Sem pedido de leitura (ou com falha), descarta o corpo sem ler: nada da resposta é guardado.
      if (json === undefined) await resposta.body?.cancel().catch(() => undefined);
      if (sucesso) return { ok: true, status: resposta.status, erro: null, json };
      if (resposta.status >= 300 && resposta.status < 400) return { ok: false, status: resposta.status, erro: `redirecionamento recusado (HTTP ${resposta.status})` };
      return { ok: false, status: resposta.status, erro: `HTTP ${resposta.status}` };
    } catch (e) {
      return { ok: false, status: 0, ...motivoDaExcecao(e) };
    }
  };
}
