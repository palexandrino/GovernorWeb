/**
 * Política de acesso somente leitura do GovernorWeb.
 *
 * Toda chamada a um tenant monitorado passa por `avaliarRequisicao` antes de sair.
 * A regra é fechada: o que não está explicitamente permitido aqui é bloqueado.
 *
 * Tipos de regra:
 *  - "leitura":  GET em APIs de dados.
 *  - "consulta": POST que só consulta (Resource Graph, Cost Management, Graph $batch só com GET).
 *  - "token":    POST de obtenção de token do próprio GovernorWeb (não altera o tenant).
 *
 * Corpos JSON são validados com esquemas ESTRITOS (chave desconhecida = bloqueio)
 * e a requisição sai com o corpo RE-SERIALIZADO a partir do objeto validado.
 * Assim, o que é conferido é exatamente o que é enviado (sem contrabando por
 * chaves duplicadas, variações de maiúsculas ou campos extras).
 */
import { z } from "zod";

export type MetodoHttp = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

type TipoRegra = "leitura" | "consulta" | "token";

interface Regra {
  host: string;
  metodo: "GET" | "POST";
  /** Expressão aplicada ao caminho já normalizado (sem query string). */
  caminho: RegExp;
  tipo: TipoRegra;
  /** Esquema do corpo JSON, obrigatório em toda regra do tipo "consulta". */
  esquemaCorpo?: z.ZodType;
}

export class ErroRequisicaoBloqueada extends Error {
  constructor(public readonly motivo: string) {
    super(`Requisição bloqueada pela política somente leitura: ${motivo}`);
    this.name = "ErroRequisicaoBloqueada";
  }
}

// ─── Esquemas de corpo ───────────────────────────────────────────────────────

/** URL relativa de sub-requisição do $batch: sem host, travessia, barra invertida ou codificação suspeita. */
const urlRelativaBatch = z
  .string()
  .max(2048)
  .refine((u) => u.startsWith("/") && !u.startsWith("//"), "URL de $batch precisa ser relativa")
  .refine((u) => !/[\\\t\n\r]|%2e|%2f|%5c|\.\./i.test(u), "URL de $batch com travessia ou codificação suspeita");

const itemBatchGraph = z
  .object({
    id: z.string().min(1).max(50),
    // Normalizamos para "GET": o que sai é sempre o valor validado.
    method: z
      .string()
      .refine((m) => m.toUpperCase() === "GET", "$batch contém método diferente de GET")
      .transform(() => "GET" as const),
    url: urlRelativaBatch,
    headers: z
      .object({ ConsistencyLevel: z.literal("eventual").optional() })
      .strict()
      .optional(),
    dependsOn: z.array(z.string().max(50)).max(20).optional(),
  })
  .strict();

const corpoBatchGraph = z
  .object({ requests: z.array(itemBatchGraph).min(1, "$batch sem requisições").max(20, "$batch acima de 20 requisições") })
  .strict();

const corpoResourceGraph = z
  .object({
    query: z.string().trim().min(1, "consulta do Resource Graph sem texto").max(20_000),
    subscriptions: z.array(z.string().max(100)).max(1000).optional(),
    managementGroups: z.array(z.string().max(100)).max(100).optional(),
    options: z
      .object({
        $top: z.number().int().min(1).max(1000).optional(),
        $skip: z.number().int().min(0).optional(),
        $skipToken: z.string().max(4096).optional(),
        resultFormat: z.enum(["objectArray", "table"]).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

// O "dataset" do Cost Management tem formato rico; o endpoint em si só consulta.
const corpoCustos = z
  .object({
    type: z.enum(["Usage", "ActualCost", "AmortizedCost"]),
    timeframe: z.enum(["MonthToDate", "BillingMonthToDate", "TheLastMonth", "TheLastBillingMonth", "WeekToDate", "Custom"]),
    timePeriod: z.object({ from: z.string().max(40), to: z.string().max(40) }).strict().optional(),
    dataset: z.record(z.string(), z.unknown()).optional(),
    includeActualCost: z.boolean().optional(),
    includeFreshPartialCost: z.boolean().optional(),
  })
  .strict();

// ─── Regras ──────────────────────────────────────────────────────────────────

const SEGMENTO = "[A-Za-z0-9._-]+";

const REGRAS: readonly Regra[] = [
  // Microsoft Graph
  { host: "graph.microsoft.com", metodo: "GET", caminho: /^\/(v1\.0|beta)\/.+$/, tipo: "leitura" },
  {
    host: "graph.microsoft.com",
    metodo: "POST",
    caminho: /^\/(v1\.0|beta)\/\$batch$/,
    tipo: "consulta",
    esquemaCorpo: corpoBatchGraph,
  },

  // Azure Resource Manager
  { host: "management.azure.com", metodo: "GET", caminho: /^\/.+$/, tipo: "leitura" },
  {
    host: "management.azure.com",
    metodo: "POST",
    caminho: /^\/providers\/Microsoft\.ResourceGraph\/resources$/,
    tipo: "consulta",
    esquemaCorpo: corpoResourceGraph,
  },
  {
    host: "management.azure.com",
    metodo: "POST",
    caminho: new RegExp(
      `^\\/(subscriptions\\/${SEGMENTO}|providers\\/Microsoft\\.Management\\/managementGroups\\/${SEGMENTO})` +
        `\\/providers\\/Microsoft\\.CostManagement\\/(query|forecast)$`,
    ),
    tipo: "consulta",
    esquemaCorpo: corpoCustos,
  },

  // Tokens do próprio GovernorWeb
  {
    host: "login.microsoftonline.com",
    metodo: "POST",
    caminho: new RegExp(`^\\/${SEGMENTO}\\/oauth2\\/v2\\.0\\/token$`),
    tipo: "token",
  },
  { host: "oauth2.googleapis.com", metodo: "POST", caminho: /^\/token$/, tipo: "token" },
  {
    host: "iamcredentials.googleapis.com",
    metodo: "POST",
    caminho: new RegExp(`^\\/v1\\/projects\\/-\\/serviceAccounts\\/${SEGMENTO}@${SEGMENTO}:signJwt$`),
    tipo: "token",
  },

  // Google Workspace
  { host: "admin.googleapis.com", metodo: "GET", caminho: /^\/admin\/(directory|reports)\/v1\/.+$/, tipo: "leitura" },
  { host: "cloudidentity.googleapis.com", metodo: "GET", caminho: /^\/v1(beta1)?\/(policies|devices).*$/, tipo: "leitura" },
  { host: "alertcenter.googleapis.com", metodo: "GET", caminho: /^\/v1beta1\/alerts.*$/, tipo: "leitura" },

  // Azure DevOps
  { host: "dev.azure.com", metodo: "GET", caminho: /^\/.+$/, tipo: "leitura" },
  { host: "vssps.dev.azure.com", metodo: "GET", caminho: /^\/.+$/, tipo: "leitura" },
  { host: "vsaex.dev.azure.com", metodo: "GET", caminho: /^\/.+$/, tipo: "leitura" },
  { host: "auditservice.dev.azure.com", metodo: "GET", caminho: /^\/.+$/, tipo: "leitura" },
];

export interface RequisicaoAvaliada {
  url: URL;
  metodo: "GET" | "POST";
  tipo: TipoRegra;
  /**
   * Corpo que deve ser ENVIADO. Para regras com esquema, é o JSON re-serializado
   * do objeto validado. Para pedidos de token, é o corpo de formulário recebido.
   */
  corpoParaEnvio?: string;
}

/**
 * Normaliza e valida a URL. Recusa tudo o que permitiria driblar a allowlist:
 * outro protocolo, credencial embutida, porta diferente, travessia de caminho,
 * caractere de controle ou fragmento.
 */
function validarUrl(bruta: string): URL {
  if (/[\t\n\r\0]/.test(bruta)) throw new ErroRequisicaoBloqueada("URL com caractere de controle");
  // Barra invertida e "%25" (porcentagem codificada, base de dupla decodificação) não têm uso legítimo aqui.
  if (/\\|%25/i.test(bruta)) throw new ErroRequisicaoBloqueada("URL com barra invertida ou codificação dupla");

  let url: URL;
  try {
    url = new URL(bruta);
  } catch {
    throw new ErroRequisicaoBloqueada("URL inválida");
  }
  if (url.protocol !== "https:") throw new ErroRequisicaoBloqueada("somente HTTPS é permitido");
  if (url.username || url.password) throw new ErroRequisicaoBloqueada("URL com credencial embutida");
  if (url.port !== "") throw new ErroRequisicaoBloqueada("porta fora do padrão HTTPS");
  if (url.hash !== "") throw new ErroRequisicaoBloqueada("URL com fragmento");

  // O caminho é extraído da string bruta, antes da normalização do parser,
  // porque o parser converte "%2e%2e" em ".." e esconderia a tentativa.
  const semEsquema = bruta.replace(/^https:\/\//i, "");
  const inicioCaminho = semEsquema.search(/[/?#]/);
  const caminhoOriginal =
    inicioCaminho === -1 ? "" : (semEsquema.slice(inicioCaminho).split(/[?#]/)[0] ?? "");

  let decodificado: string;
  try {
    decodificado = decodeURIComponent(caminhoOriginal);
  } catch {
    throw new ErroRequisicaoBloqueada("caminho com codificação inválida");
  }
  if (
    /%2e|%2f|%5c|\\/i.test(caminhoOriginal) ||
    /(^|\/)\.{1,2}(\/|$)|\\/.test(decodificado)
  ) {
    throw new ErroRequisicaoBloqueada("caminho com travessia ou codificação suspeita");
  }
  return url;
}

/** Interpreta o corpo para a política. Strings JSON viram objeto; o resto fica como texto. */
function interpretarCorpo(corpo: unknown): unknown {
  if (typeof corpo !== "string") return corpo;
  try {
    return JSON.parse(corpo) as unknown;
  } catch {
    return corpo;
  }
}

/**
 * Decide se a requisição pode sair. Lança `ErroRequisicaoBloqueada` quando não pode.
 * O corpo pode vir como objeto ou como string (JSON ou formulário).
 */
export function avaliarRequisicao(metodo: string, urlBruta: string, corpo?: unknown): RequisicaoAvaliada {
  const metodoNormalizado = metodo.toUpperCase();
  if (metodoNormalizado !== "GET" && metodoNormalizado !== "POST") {
    throw new ErroRequisicaoBloqueada(`método ${metodoNormalizado} não é permitido`);
  }

  const url = validarUrl(urlBruta);
  const host = url.hostname.toLowerCase();

  const candidatas = REGRAS.filter((r) => r.host === host && r.metodo === metodoNormalizado);
  if (candidatas.length === 0) {
    throw new ErroRequisicaoBloqueada(`host ou método fora da allowlist (${metodoNormalizado} ${host})`);
  }

  const regra = candidatas.find((r) => r.caminho.test(url.pathname));
  if (!regra) throw new ErroRequisicaoBloqueada(`caminho não permitido em ${host}`);

  if (metodoNormalizado === "GET") {
    if (corpo !== undefined) throw new ErroRequisicaoBloqueada("GET com corpo não é permitido");
    return { url, metodo: "GET", tipo: regra.tipo };
  }

  if (regra.esquemaCorpo) {
    const resultado = regra.esquemaCorpo.safeParse(interpretarCorpo(corpo));
    if (!resultado.success) {
      throw new ErroRequisicaoBloqueada(resultado.error.issues[0]?.message ?? "corpo fora do esquema permitido");
    }
    return { url, metodo: "POST", tipo: regra.tipo, corpoParaEnvio: JSON.stringify(resultado.data) };
  }

  // Pedido de token: corpo de formulário (texto). Objetos não são aceitos aqui.
  if (regra.tipo === "token") {
    if (corpo !== undefined && typeof corpo !== "string") {
      throw new ErroRequisicaoBloqueada("pedido de token precisa de corpo em formulário");
    }
    return { url, metodo: "POST", tipo: regra.tipo, ...(corpo !== undefined ? { corpoParaEnvio: corpo } : {}) };
  }

  throw new ErroRequisicaoBloqueada("regra de POST sem esquema de corpo");
}

/** Lista de hosts permitidos, usada na documentação e nos testes. */
export const HOSTS_PERMITIDOS: readonly string[] = [...new Set(REGRAS.map((r) => r.host))];
