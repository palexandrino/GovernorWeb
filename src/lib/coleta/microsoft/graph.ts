/**
 * Cliente mínimo do Microsoft Graph sobre o fetch somente leitura.
 * Faz paginação (@odata.nextLink), respeita throttling (429/503 com Retry-After)
 * e transforma 401/403 em erro de permissão, para a coleta seguir com o que puder.
 */
export class ErroPermissaoGraph extends Error {
  constructor(public readonly recurso: string, public readonly status: number) {
    super(`sem permissão para ${recurso} (HTTP ${status})`);
    this.name = "ErroPermissaoGraph";
  }
}

export class ErroGraph extends Error {
  constructor(public readonly recurso: string, public readonly status: number) {
    super(`falha ao ler ${recurso} (HTTP ${status})`);
    this.name = "ErroGraph";
  }
}

const BASE = "https://graph.microsoft.com";
const MAX_TENTATIVAS = 4;
const ESPERA_MAXIMA_MS = 30_000;

export interface OpcoesGraph {
  token: () => Promise<string>;
  fetchImpl: typeof fetch;
  /** Limite de páginas por recurso: protege contra loop de paginação e tenants gigantes. */
  maxPaginas?: number;
  esperar?: (ms: number) => Promise<void>;
}

const esperaPadrao = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function criarClienteGraph(opcoes: OpcoesGraph) {
  const esperar = opcoes.esperar ?? esperaPadrao;
  const maxPaginas = opcoes.maxPaginas ?? 200;

  async function obter(url: string, recurso: string, cabecalhos: Record<string, string> = {}): Promise<unknown> {
    for (let tentativa = 1; ; tentativa++) {
      const resposta = await opcoes.fetchImpl(url, {
        method: "GET",
        headers: { authorization: `Bearer ${await opcoes.token()}`, accept: "application/json", ...cabecalhos },
      });
      if (resposta.ok) return resposta.json();
      if ((resposta.status === 429 || resposta.status === 503 || resposta.status === 504) && tentativa < MAX_TENTATIVAS) {
        const retry = Number(resposta.headers.get("retry-after"));
        await esperar(Math.min(Number.isFinite(retry) && retry > 0 ? retry * 1000 : 2 ** tentativa * 1000, ESPERA_MAXIMA_MS));
        continue;
      }
      if (resposta.status === 401 || resposta.status === 403) throw new ErroPermissaoGraph(recurso, resposta.status);
      throw new ErroGraph(recurso, resposta.status);
    }
  }

  /** Lê todas as páginas de uma coleção. `caminho` começa com /v1.0 ou /beta. */
  async function listar<T>(caminho: string, recurso: string, cabecalhos: Record<string, string> = {}): Promise<T[]> {
    const itens: T[] = [];
    let url: string | undefined = `${BASE}${caminho}`;
    for (let pagina = 0; url; pagina++) {
      if (pagina >= maxPaginas) throw new ErroGraph(`${recurso} (limite de ${maxPaginas} páginas)`, 0);
      const json = (await obter(url, recurso, cabecalhos)) as { value?: T[]; "@odata.nextLink"?: string };
      itens.push(...(json.value ?? []));
      const proxima = json["@odata.nextLink"];
      // O próximo link precisa continuar no Graph; a política somente leitura confere de novo.
      url = typeof proxima === "string" && proxima.startsWith(`${BASE}/`) ? proxima : undefined;
    }
    return itens;
  }

  /** Uma leitura só (sem paginar): usada no teste de acesso do conector. */
  const obterUm = (caminho: string, recurso: string) => obter(`${BASE}${caminho}`, recurso);
  return { listar, obterUm };
}

export type ClienteGraph = ReturnType<typeof criarClienteGraph>;
