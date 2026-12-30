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
import { ESCOPOS_PERMITIDOS_GOOGLE } from "./google/escopos";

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
  /** Conferência extra que depende da URL e do corpo validado (devolve o motivo do bloqueio). */
  conferir?: (url: URL, corpo: unknown) => string | null;
  /** Para pedidos de token em formulário: confere os campos (devolve o motivo do bloqueio). */
  conferirFormulario?: (form: URLSearchParams) => string | null;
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

/**
 * signJwt do IAM Credentials (issue #21): a service account assina, com a chave gerenciada pelo
 * Google, a asserção da delegação em todo o domínio. Sem este esquema a credencial federada
 * poderia assinar qualquer JWT, inclusive com escopo de escrita. Só passa a asserção para o
 * endpoint de token do Google, com escopos `admin.*.readonly` e validade de até 1 hora.
 */
const TOLERANCIA_RELOGIO_S = 300;
const assercaoDelegacao = z
  .object({
    iss: z.string().regex(/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/, "emissor da asserção não é uma service account"),
    sub: z.string().email("sub da asserção precisa ser o e-mail do administrador delegado").max(320),
    aud: z.literal("https://oauth2.googleapis.com/token"),
    // Lista exata dos escopos somente leitura do GovernorWeb (google/escopos.ts), sem repetição.
    scope: z
      .string()
      .max(2000)
      .refine((s) => {
        const lista = s.split(" ");
        return lista.length > 0 && new Set(lista).size === lista.length && lista.every((e) => ESCOPOS_PERMITIDOS_GOOGLE.has(e));
      }, "asserção com escopo fora da lista somente leitura do GovernorWeb"),
    iat: z.number().int(),
    nbf: z.number().int().optional(),
    exp: z.number().int(),
    jti: z.uuid().optional(),
  })
  .strict()
  .refine((a) => a.exp > a.iat && a.exp - a.iat <= 3600, "asserção com validade acima de 1 hora")
  // Ancorada no relógio: nada de asserção vencida nem pré-assinada para o futuro.
  .refine((a) => {
    const agora = Math.floor(Date.now() / 1000);
    return Math.abs(a.iat - agora) <= TOLERANCIA_RELOGIO_S && a.exp > agora;
  }, "asserção fora da janela de tempo (iat longe de agora ou exp no passado)");

const corpoSignJwt = z
  .object({
    payload: z
      .string()
      .max(4000)
      .transform((texto, ctx) => {
        try {
          return JSON.parse(texto) as unknown;
        } catch {
          ctx.addIssue({ code: "custom", message: "payload do signJwt não é JSON" });
          return z.NEVER;
        }
      })
      .pipe(assercaoDelegacao)
      // O que sai é a asserção validada, re-serializada (nada além dos campos conhecidos).
      .transform((a) => JSON.stringify(a)),
  })
  .strict();

/** STS do Google: só a troca de token documentada, nenhum outro parâmetro. */
function conferirTrocaSts(form: URLSearchParams): string | null {
  const esperado = new Map([
    ["grant_type", "urn:ietf:params:oauth:grant-type:token-exchange"],
    ["scope", "https://www.googleapis.com/auth/cloud-platform"],
    ["requested_token_type", "urn:ietf:params:oauth:token-type:access_token"],
    ["subject_token_type", "urn:ietf:params:oauth:token-type:jwt"],
  ]);
  const chaves = [...form.keys()];
  if (new Set(chaves).size !== chaves.length) return "troca no STS com parâmetro repetido";
  const permitidas = new Set([...esperado.keys(), "audience", "subject_token"]);
  if (chaves.some((k) => !permitidas.has(k)) || chaves.length !== permitidas.size) return "troca no STS com parâmetros fora do esperado";
  for (const [k, v] of esperado) if (form.get(k) !== v) return `troca no STS com ${k} inesperado`;
  if (!/^\/\/iam\.googleapis\.com\/projects\/\d{1,20}\/locations\/global\/workloadIdentityPools\/[a-z0-9-]{4,32}\/providers\/[a-z0-9-]{4,32}$/.test(form.get("audience") ?? "")) {
    return "troca no STS com audiência fora do formato do pool";
  }
  return null;
}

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
  // Federação sem chave (issue #21): troca do token do Entra no STS do Google...
  {
    host: "sts.googleapis.com",
    metodo: "POST",
    caminho: /^\/v1\/token$/,
    tipo: "token",
    conferirFormulario: conferirTrocaSts,
  },
  // ...e assinatura remota da asserção, só com payload de delegação somente leitura.
  {
    host: "iamcredentials.googleapis.com",
    metodo: "POST",
    caminho: /^\/v1\/projects\/-\/serviceAccounts\/[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com:signJwt$/,
    tipo: "token",
    esquemaCorpo: corpoSignJwt,
    // A service account do caminho é a que assina: precisa ser o emissor da asserção.
    conferir: (url, corpo) => {
      const sa = /serviceAccounts\/([^/:]+):signJwt$/.exec(url.pathname)?.[1];
      const iss = (JSON.parse((corpo as { payload: string }).payload) as { iss?: string }).iss;
      return sa && iss === sa ? null : "emissor da asserção diferente da service account do caminho";
    },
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
    const motivo = regra.conferir?.(url, resultado.data);
    if (motivo) throw new ErroRequisicaoBloqueada(motivo);
    return { url, metodo: "POST", tipo: regra.tipo, corpoParaEnvio: JSON.stringify(resultado.data) };
  }

  // Pedido de token: corpo de formulário (texto). Objetos não são aceitos aqui.
  if (regra.tipo === "token") {
    if (corpo !== undefined && typeof corpo !== "string") {
      throw new ErroRequisicaoBloqueada("pedido de token precisa de corpo em formulário");
    }
    if (regra.conferirFormulario) {
      const motivo = corpo === undefined ? "pedido de token sem corpo" : regra.conferirFormulario(new URLSearchParams(corpo));
      if (motivo) throw new ErroRequisicaoBloqueada(motivo);
    }
    return { url, metodo: "POST", tipo: regra.tipo, ...(corpo !== undefined ? { corpoParaEnvio: corpo } : {}) };
  }

  throw new ErroRequisicaoBloqueada("regra de POST sem esquema de corpo");
}

/** Lista de hosts permitidos, usada na documentação e nos testes. */
export const HOSTS_PERMITIDOS: readonly string[] = [...new Set(REGRAS.map((r) => r.host))];
