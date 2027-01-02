/**
 * Canais de chamado: JIRA (Jira Cloud, REST API v3) e SERVICENOW (Table API, tabela incident).
 *
 * A entrega é "pelo menos uma vez": se o coletor cair entre abrir o chamado e gravar o resultado,
 * o alerta sai de novo. Para não abrir dois chamados, antes de criar procura um já aberto para o
 * mesmo alerta (rótulo `gw-alerta-<id>` no Jira, `correlation_id` no ServiceNow).
 *
 * Exceção E9 (docs/security-exceptions.md): sistemas do próprio cliente, origem fixa na partida;
 * o chamado não traz dado pessoal (o que aconteceu, o id e o link para a tela).
 */
import type { CanalJira, CanalServiceNow } from "./config";
import { criarClienteSaida, type ResultadoEnvio } from "./http-saida";
import { resumoDoAlerta, textoDoAlerta, type AlertaParaEnvio } from "./montar";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function basica(usuario: string, segredo: string): string {
  return `Basic ${Buffer.from(`${usuario}:${segredo}`, "utf8").toString("base64")}`;
}

// ─── Jira ──────────────────────────────────────────────────────────────────

const PRIORIDADE_ROTULO = new Map([
  ["CRITICA", "severidade-critica"],
  ["ALTA", "severidade-alta"],
  ["MEDIA", "severidade-media"],
  ["BAIXA", "severidade-baixa"],
]);

/** Descrição em Atlassian Document Format: um parágrafo por linha, só texto (nada de marcação). */
function adf(texto: string) {
  return {
    type: "doc",
    version: 1,
    content: texto.split("\n").map((linha) => (linha ? { type: "paragraph", content: [{ type: "text", text: linha }] } : { type: "paragraph" })),
  };
}

export function corpoJira(canal: CanalJira, a: AlertaParaEnvio, urlPublica: string | null) {
  const r = resumoDoAlerta(a, urlPublica);
  return {
    fields: {
      project: { key: canal.projeto },
      issuetype: { name: canal.tipo },
      summary: r.assunto.slice(0, 250),
      description: adf(textoDoAlerta(a, urlPublica)),
      labels: ["governorweb", `gw-alerta-${a.id}`, PRIORIDADE_ROTULO.get(a.severidade) ?? "severidade-media"],
    },
  };
}

export function criarClienteJira(canal: CanalJira, urlPublica: string | null, fetchImpl?: typeof fetch) {
  const requisitar = criarClienteSaida(canal.url, fetchImpl);
  const auth = basica(canal.email, canal.token);
  const cabecalhos = { authorization: auth, accept: "application/json" };

  return async function enviar(alerta: AlertaParaEnvio): Promise<ResultadoEnvio> {
    // O id vem do banco, mas confere: ele entra na JQL.
    if (!UUID.test(alerta.id)) return { ok: false, erro: "id de alerta inválido" };
    const busca = new URL("/rest/api/3/search/jql", canal.url.origin);
    busca.searchParams.set("jql", `project = "${canal.projeto}" AND labels = "gw-alerta-${alerta.id}"`);
    busca.searchParams.set("maxResults", "1");
    busca.searchParams.set("fields", "key");
    const existente = await requisitar(busca, { metodo: "GET", cabecalhos, lerJson: true });
    if (!existente.ok) return { ok: false, erro: `consulta do chamado: ${existente.erro}`, tempoEsgotado: existente.tempoEsgotado };
    const issues = (existente.json as { issues?: unknown } | undefined)?.issues;
    if (!Array.isArray(issues)) return { ok: false, erro: "consulta do chamado: resposta inesperada" };
    if (issues.length > 0) return { ok: true, erro: null };

    const r = await requisitar(new URL("/rest/api/3/issue", canal.url.origin), {
      metodo: "POST",
      cabecalhos: { ...cabecalhos, "content-type": "application/json" },
      corpo: JSON.stringify(corpoJira(canal, alerta, urlPublica)),
    });
    return { ok: r.ok, erro: r.erro, tempoEsgotado: r.tempoEsgotado };
  };
}

// ─── ServiceNow ────────────────────────────────────────────────────────────

/** Urgência e impacto (1 alto, 2 médio, 3 baixo): a prioridade sai da matriz do próprio ServiceNow. */
const URGENCIA_IMPACTO = new Map<string, [string, string]>([
  ["CRITICA", ["1", "1"]],
  ["ALTA", ["1", "2"]],
  ["MEDIA", ["2", "2"]],
  ["BAIXA", ["3", "3"]],
]);

const SYS_ID = /^[0-9a-f]{32}$/;

/** Corpo do incidente. `grupoSysId`: o grupo já resolvido (sys_id), ou nenhum. */
export function corpoServiceNow(canal: CanalServiceNow, a: AlertaParaEnvio, urlPublica: string | null, grupoSysId: string | null = canal.grupo && SYS_ID.test(canal.grupo) ? canal.grupo : null) {
  const r = resumoDoAlerta(a, urlPublica);
  const [urgency, impact] = URGENCIA_IMPACTO.get(a.severidade) ?? ["2", "2"];
  return {
    short_description: r.assunto.slice(0, 160),
    description: textoDoAlerta(a, urlPublica),
    correlation_id: a.id,
    correlation_display: "GovernorWeb",
    urgency,
    impact,
    ...(grupoSysId ? { assignment_group: grupoSysId } : {}),
  };
}

export function criarClienteServiceNow(canal: CanalServiceNow, urlPublica: string | null, fetchImpl?: typeof fetch) {
  const requisitar = criarClienteSaida(canal.url, fetchImpl);
  const cabecalhos = { authorization: basica(canal.usuario, canal.senha), accept: "application/json" };
  // Grupo pelo nome: resolvido uma vez para o sys_id (sem sysparm_input_display_value, que faria a
  // instância ler urgência e impacto como rótulos).
  let grupoSysId: string | null = canal.grupo && SYS_ID.test(canal.grupo) ? canal.grupo : null;

  async function resolverGrupo(): Promise<ResultadoEnvio | null> {
    if (!canal.grupo || grupoSysId) return null;
    const busca = new URL("/api/now/table/sys_user_group", canal.url.origin);
    // O nome já foi validado na partida (sem ^, = nem aspas): não altera a consulta.
    busca.searchParams.set("sysparm_query", `name=${canal.grupo}`);
    busca.searchParams.set("sysparm_fields", "sys_id");
    busca.searchParams.set("sysparm_limit", "1");
    const r = await requisitar(busca, { metodo: "GET", cabecalhos, lerJson: true });
    if (!r.ok) return { ok: false, erro: `consulta do grupo: ${r.erro}`, tempoEsgotado: r.tempoEsgotado };
    const id = ((r.json as { result?: { sys_id?: unknown }[] } | undefined)?.result ?? [])[0]?.sys_id;
    if (typeof id !== "string" || !SYS_ID.test(id)) return { ok: false, erro: "grupo de atribuição não encontrado" };
    grupoSysId = id;
    return null;
  }

  return async function enviar(alerta: AlertaParaEnvio): Promise<ResultadoEnvio> {
    if (!UUID.test(alerta.id)) return { ok: false, erro: "id de alerta inválido" };
    const falhaGrupo = await resolverGrupo();
    if (falhaGrupo) return falhaGrupo;
    const busca = new URL("/api/now/table/incident", canal.url.origin);
    busca.searchParams.set("sysparm_query", `correlation_id=${alerta.id}`);
    busca.searchParams.set("sysparm_fields", "sys_id");
    busca.searchParams.set("sysparm_limit", "1");
    const existente = await requisitar(busca, { metodo: "GET", cabecalhos, lerJson: true });
    if (!existente.ok) return { ok: false, erro: `consulta do incidente: ${existente.erro}`, tempoEsgotado: existente.tempoEsgotado };
    const resultado = (existente.json as { result?: unknown } | undefined)?.result;
    if (!Array.isArray(resultado)) return { ok: false, erro: "consulta do incidente: resposta inesperada" };
    if (resultado.length > 0) return { ok: true, erro: null };

    const criar = new URL("/api/now/table/incident", canal.url.origin);
    criar.searchParams.set("sysparm_fields", "sys_id");
    const r = await requisitar(criar, {
      metodo: "POST",
      cabecalhos: { ...cabecalhos, "content-type": "application/json" },
      corpo: JSON.stringify(corpoServiceNow(canal, alerta, urlPublica, grupoSysId)),
    });
    return { ok: r.ok, erro: r.erro, tempoEsgotado: r.tempoEsgotado };
  };
}
