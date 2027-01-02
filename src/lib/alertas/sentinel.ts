/**
 * Canal SENTINEL: grava o alerta numa tabela personalizada do Log Analytics pela Logs Ingestion API
 * do Azure Monitor (DCE/DCR), com o token da identidade gerenciada do coletor. Sem chave de
 * workspace e sem segredo: a identidade só tem *Monitoring Metrics Publisher* na DCR.
 *
 * Exceção E9 (docs/security-exceptions.md): o workspace é do próprio cliente, não um tenant
 * monitorado. Host preso a *.ingest.monitor.azure.com (validado em config.ts).
 */
import { tokenIdentidadeGerenciadaComValidade } from "@/lib/plataforma/identidade-gerenciada";
import type { CanalSentinel } from "./config";
import { criarClienteSaida, type ResultadoEnvio } from "./http-saida";
import { resumoDoAlerta, type AlertaParaEnvio } from "./montar";

const RECURSO_MONITOR = "https://monitor.azure.com";
const VERSAO_API = "2023-01-01";
/** Guarda o token no máximo por 30 min e, com o vencimento informado, até 5 min antes dele. */
const VALIDADE_TOKEN_MS = 30 * 60_000;
const MARGEM_TOKEN_MS = 5 * 60_000;

type ObterToken = (recurso: string, clientId: string | undefined) => Promise<{ token: string; expiraEm: number | null }>;

/** Linha da tabela GovernorWebAlertas_CL (as colunas batem com o fluxo da DCR no Bicep). */
export function registroSentinel(a: AlertaParaEnvio, urlPublica: string | null, agora: Date) {
  const r = resumoDoAlerta(a, urlPublica);
  return {
    TimeGenerated: agora.toISOString(),
    AlertaId: a.id,
    OrganizacaoId: a.organizacaoId,
    Origem: a.origem,
    Categoria: a.categoria,
    Titulo: r.titulo,
    Severidade: a.severidade,
    CriadoEm: a.criadoEm.toISOString(),
    Link: r.link ?? "",
  };
}

export function criarClienteSentinel(canal: CanalSentinel, urlPublica: string | null, opcoes: { fetchImpl?: typeof fetch; obterToken?: ObterToken } = {}) {
  const requisitar = criarClienteSaida(canal.endpoint, opcoes.fetchImpl);
  const obterToken = opcoes.obterToken ?? ((recurso, clientId) => tokenIdentidadeGerenciadaComValidade(recurso, clientId));
  const destino = new URL(`/dataCollectionRules/${canal.dcrId}/streams/${canal.stream}`, canal.endpoint.origin);
  destino.searchParams.set("api-version", VERSAO_API);
  let cache: { token: string; ate: number } | null = null;

  return async function enviar(alerta: AlertaParaEnvio, agora = new Date()): Promise<ResultadoEnvio> {
    if (!cache || cache.ate <= Date.now()) {
      try {
        const t = await obterToken(RECURSO_MONITOR, canal.clientId);
        cache = { token: t.token, ate: Math.min(Date.now() + VALIDADE_TOKEN_MS, t.expiraEm !== null ? t.expiraEm - MARGEM_TOKEN_MS : Infinity) };
      } catch {
        return { ok: false, erro: "sem token da identidade gerenciada" };
      }
    }
    const r = await requisitar(destino, {
      metodo: "POST",
      cabecalhos: { "content-type": "application/json", authorization: `Bearer ${cache.token}`, "x-ms-client-request-id": alerta.id },
      corpo: JSON.stringify([registroSentinel(alerta, urlPublica, agora)]),
    });
    // Token recusado (papel removido, expirado antes da hora): pede outro na próxima tentativa.
    if (r.status === 401 || r.status === 403) cache = null;
    return { ok: r.ok, erro: r.erro, tempoEsgotado: r.tempoEsgotado };
  };
}
