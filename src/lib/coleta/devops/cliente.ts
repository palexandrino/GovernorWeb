/**
 * Cliente mínimo das APIs REST do Azure DevOps sobre o fetch somente leitura.
 * Hosts: vsaex.dev.azure.com (licenças/entitlements), vssps.dev.azure.com (Graph do DevOps) e
 * auditservice.dev.azure.com (log de auditoria da organização).
 * Paginação por continuationToken (no corpo ou no cabeçalho x-ms-continuationtoken),
 * throttling com Retry-After e 401/403 como erro de permissão (reusa os erros do Graph,
 * que a execução já sabe tratar).
 */
import { ErroGraph, ErroPermissaoGraph } from "../microsoft/graph";

const MAX_TENTATIVAS = 4;
const ESPERA_MAXIMA_MS = 30_000;
const esperaPadrao = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

import { organizacaoDevOpsValida } from "@/lib/conectores/identificador";
export { organizacaoDevOpsValida };

export type HostDevOps = "vsaex" | "vssps" | "auditservice";

export interface OpcoesDevOps {
  organizacao: string;
  token: () => Promise<string>;
  fetchImpl: typeof fetch;
  maxPaginas?: number;
  esperar?: (ms: number) => Promise<void>;
}

export function criarClienteDevOps(opcoes: OpcoesDevOps) {
  if (!organizacaoDevOpsValida(opcoes.organizacao)) throw new ErroGraph("organização do Azure DevOps inválida", 0);
  const esperar = opcoes.esperar ?? esperaPadrao;
  const maxPaginas = opcoes.maxPaginas ?? 200;
  const org = encodeURIComponent(opcoes.organizacao);

  async function obter(url: string, recurso: string): Promise<{ json: unknown; continuacao: string | null }> {
    for (let tentativa = 1; ; tentativa++) {
      const resposta = await opcoes.fetchImpl(url, {
        method: "GET",
        headers: { authorization: `Bearer ${await opcoes.token()}`, accept: "application/json" },
      });
      // Sem token válido o DevOps devolve 203 (página de login) ou redireciona: é permissão negada.
      // O fetch somente leitura já não segue redirecionamentos.
      if (resposta.status === 203 || (resposta.status >= 300 && resposta.status < 400)) throw new ErroPermissaoGraph(recurso, resposta.status);
      if (resposta.ok) return { json: await resposta.json(), continuacao: resposta.headers.get("x-ms-continuationtoken") };
      if ((resposta.status === 429 || resposta.status === 503 || resposta.status === 504) && tentativa < MAX_TENTATIVAS) {
        const retry = Number(resposta.headers.get("retry-after"));
        await esperar(Math.min(Number.isFinite(retry) && retry > 0 ? retry * 1000 : 2 ** tentativa * 1000, ESPERA_MAXIMA_MS));
        continue;
      }
      if (resposta.status === 401 || resposta.status === 403) throw new ErroPermissaoGraph(recurso, resposta.status);
      throw new ErroGraph(recurso, resposta.status);
    }
  }

  /** Lê todas as páginas. `caminho` começa com /_apis/ e já traz api-version. */
  async function listar<T>(host: HostDevOps, caminho: string, recurso: string, campo: "items" | "value" | "decoratedAuditLogEntries" = "value"): Promise<T[]> {
    const itens: T[] = [];
    let token: string | null = null;
    for (let pagina = 0; ; pagina++) {
      if (pagina >= maxPaginas) throw new ErroGraph(`${recurso} (limite de ${maxPaginas} páginas)`, 0);
      const url = new URL(`https://${host}.dev.azure.com/${org}${caminho}`);
      if (token) url.searchParams.set("continuationToken", token);
      const { json, continuacao } = await obter(url.toString(), recurso);
      const corpo = json as Record<string, unknown>;
      // eslint-disable-next-line security/detect-object-injection -- campo vem de uma lista fixa
      const lote = corpo[campo];
      if (Array.isArray(lote)) itens.push(...(lote as T[]));
      // A auditoria devolve um token mesmo na última página; `hasMore: false` encerra.
      if (corpo.hasMore === false) break;
      const proximo = typeof corpo.continuationToken === "string" && corpo.continuationToken ? corpo.continuationToken : continuacao;
      if (!proximo || proximo === token) break;
      token = proximo;
    }
    return itens;
  }

  const obterUm = (host: HostDevOps, caminho: string, recurso: string) => obter(`https://${host}.dev.azure.com/${org}${caminho}`, recurso).then((r) => r.json);
  return { listar, obterUm };
}

export type ClienteDevOps = ReturnType<typeof criarClienteDevOps>;
