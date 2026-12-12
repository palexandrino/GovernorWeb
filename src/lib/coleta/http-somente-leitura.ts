/**
 * Cliente HTTP único dos coletores.
 *
 * Tudo o que sai para um tenant monitorado passa por aqui. A decisão de permitir
 * ou bloquear fica em `politica-leitura.ts`; este arquivo aplica a decisão:
 *  - envia o corpo re-serializado que a política validou (nunca o original);
 *  - só deixa passar cabeçalhos de uma allowlist (bloqueia override de método);
 *  - não segue redirecionamento e põe limite de tempo.
 *
 * `fetchSomenteLeitura` tem a mesma assinatura do `fetch` global, para ser
 * injetado nos SDKs (Microsoft Graph, Azure, Google) sem caminho paralelo.
 */

import { avaliarRequisicao, ErroRequisicaoBloqueada } from "./politica-leitura";

const TEMPO_LIMITE_PADRAO_MS = 30_000;

/** Cabeçalhos que podem sair. Qualquer outro (ex.: X-HTTP-Method-Override) bloqueia a requisição. */
const CABECALHOS_PERMITIDOS = new Set([
  "authorization",
  "accept",
  "accept-language",
  "content-type",
  "consistencylevel",
  "user-agent",
  "x-ms-client-request-id",
  "client-request-id",
  "sdkversion",
  "prefer",
]);

type Fetch = typeof fetch;

/** Converte o corpo recebido pelo fetch em algo que a política consegue inspecionar. */
function lerCorpo(corpo: BodyInit | null | undefined): string | undefined {
  if (corpo === undefined || corpo === null) return undefined;
  if (typeof corpo === "string") return corpo;
  if (corpo instanceof URLSearchParams) return corpo.toString();
  // Streams, blobs e buffers não podem ser inspecionados de forma confiável.
  throw new ErroRequisicaoBloqueada("tipo de corpo não inspecionável");
}

function filtrarCabecalhos(entrada: HeadersInit | undefined): Headers {
  const cabecalhos = new Headers(entrada);
  for (const nome of cabecalhos.keys()) {
    if (!CABECALHOS_PERMITIDOS.has(nome.toLowerCase())) {
      throw new ErroRequisicaoBloqueada(`cabeçalho não permitido: ${nome}`);
    }
  }
  return cabecalhos;
}

/**
 * Cria um `fetch` restrito. Recebe a implementação real como parâmetro para
 * permitir testes sem rede.
 */
export function criarFetchSomenteLeitura(fetchReal: Fetch = fetch, tempoLimiteMs = TEMPO_LIMITE_PADRAO_MS): Fetch {
  return async function fetchSomenteLeitura(entrada, init) {
    if (entrada instanceof Request) {
      // Um Request pronto pode carregar corpo em stream; exigimos URL + init explícitos.
      throw new ErroRequisicaoBloqueada("use URL e opções explícitas, não um objeto Request");
    }

    const url = entrada instanceof URL ? entrada.toString() : String(entrada);
    const metodo = (init?.method ?? "GET").toUpperCase();
    const cabecalhos = filtrarCabecalhos(init?.headers);
    const avaliada = avaliarRequisicao(metodo, url, lerCorpo(init?.body));

    const limiteDeTempo = AbortSignal.timeout(tempoLimiteMs);
    const sinal = init?.signal ? AbortSignal.any([init.signal, limiteDeTempo]) : limiteDeTempo;

    // Só repassamos campos conhecidos de `init`; nada mais do chamador chega à rede.
    const resposta = await fetchReal(avaliada.url.toString(), {
      method: avaliada.metodo,
      headers: cabecalhos,
      ...(avaliada.corpoParaEnvio !== undefined ? { body: avaliada.corpoParaEnvio } : {}),
      // Redirecionamento poderia levar a um host fora da allowlist.
      redirect: "manual",
      signal: sinal,
    });

    if (resposta.status >= 300 && resposta.status < 400) {
      throw new ErroRequisicaoBloqueada(`redirecionamento recusado (HTTP ${resposta.status})`);
    }
    return resposta;
  };
}

export const fetchSomenteLeitura = criarFetchSomenteLeitura();
