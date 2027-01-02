/**
 * Configuração dos alertas e das integrações de saída, lida do ambiente do coletor. Endereços e
 * credenciais vêm do Key Vault (no Azure) ou do ambiente, nunca do banco nem da web.
 *
 * Cada canal é ligado só quando a variável principal dele existe, tem severidade mínima própria
 * (padrão: a geral) e fila própria no outbox: uma falha no SIEM não segura o e-mail.
 *
 *  - WEBHOOK     POST JSON assinado (Teams, Slack, n8n, Logic Apps, SOAR)       v0.3.0-alpha.2
 *  - EMAIL       SMTP com TLS obrigatório                                       v0.3.0-alpha.5
 *  - SENTINEL    Logs Ingestion API do Azure Monitor, com identidade gerenciada v0.3.0-alpha.5
 *  - SYSLOG      syslog RFC 5424 sobre TLS (RFC 5425), mensagem em CEF          v0.3.0-alpha.5
 *  - JIRA        chamado no Jira Cloud (API v3)                                 v0.3.0-alpha.5
 *  - SERVICENOW  incidente no ServiceNow (Table API)                            v0.3.0-alpha.5
 */
import { isIP } from "node:net";
import type { Severidade } from "@/lib/postura/regras";

export const CANAIS = ["WEBHOOK", "EMAIL", "SENTINEL", "SYSLOG", "JIRA", "SERVICENOW"] as const;
export type Canal = (typeof CANAIS)[number];

interface BaseCanal {
  severidadeMinima: Severidade;
}
export interface CanalWebhook extends BaseCanal {
  canal: "WEBHOOK";
  url: URL;
  /** Chave da assinatura HMAC-SHA256 (opcional, mas recomendada). */
  segredo: string | null;
}
export interface CanalEmail extends BaseCanal {
  canal: "EMAIL";
  host: string;
  porta: number;
  /** Sem TLS: só servidor local fora de produção (Mailpit, MailHog). */
  semTls: boolean;
  usuario: string | null;
  senha: string | null;
  de: string;
  para: string[];
}
export interface CanalSentinel extends BaseCanal {
  canal: "SENTINEL";
  /** Endpoint de ingestão (DCE ou o da própria DCR), só a origem. */
  endpoint: URL;
  dcrId: string;
  stream: string;
  clientId: string | undefined;
}
export interface CanalSyslog extends BaseCanal {
  canal: "SYSLOG";
  host: string;
  porta: number;
  /** CA que assina o certificado do receptor (opcional; sem ela, vale a cadeia pública). */
  caPem: string | null;
  /** Nome conferido no certificado, quando o host é um IP (opcional). */
  nomeServidor: string | null;
}
export interface CanalJira extends BaseCanal {
  canal: "JIRA";
  url: URL;
  email: string;
  token: string;
  projeto: string;
  tipo: string;
}
export interface CanalServiceNow extends BaseCanal {
  canal: "SERVICENOW";
  url: URL;
  usuario: string;
  senha: string;
  grupo: string | null;
}
export type ConfigCanal = CanalWebhook | CanalEmail | CanalSentinel | CanalSyslog | CanalJira | CanalServiceNow;

export interface ConfigAlertas {
  /** Severidade mínima geral (padrão dos canais sem a própria). */
  severidadeMinima: Severidade;
  /** Endereço público da web, para o link do alerta (opcional). */
  urlPublica: string | null;
  canais: ConfigCanal[];
}

export class ErroConfigAlertas extends Error {}

type Ambiente = Readonly<Record<string, string | undefined>>;

const SEVERIDADES: readonly Severidade[] = ["BAIXA", "MEDIA", "ALTA", "CRITICA"];
const LOCAIS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const CARACTERES_DNS = /^[a-z0-9-]{1,63}$/;
const LOCAL_EMAIL = /^[^\s@<>()[\],;:"\\]{1,64}$/;
const TLD = /^[a-z]{2,63}$/;
const MAX_DESTINATARIOS = 20;
// Logs Ingestion: https://<nome>.<região>-1.ingest.monitor.azure.com (DCE ou endpoint da DCR). Só Azure público.
const SUFIXO_INGESTAO = ".ingest.monitor.azure.com";
const DCR_ID = /^dcr-[0-9a-f]{32}$/;
const STREAM = /^Custom-[A-Za-z0-9_]{1,80}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROJETO_JIRA = /^[A-Z][A-Z0-9_]{1,9}$/;
const TIPO_JIRA = /^[\p{L}\p{N} _-]{1,40}$/u;
const GRUPO_SNOW = /^(?:[0-9a-f]{32}|[\p{L}\p{N} ._-]{1,80})$/u;

/** Rótulo DNS: 1 a 63 letras, dígitos ou hífen, sem hífen nas pontas. */
function rotuloDns(r: string): boolean {
  return CARACTERES_DNS.test(r) && !r.startsWith("-") && !r.endsWith("-");
}

/** Nome DNS: rótulos válidos, até 253 caracteres no total. */
function nomeDns(h: string): boolean {
  return h.length >= 1 && h.length <= 253 && h.split(".").every((r) => rotuloDns(r));
}

/** Endpoint de ingestão: exatamente <nome>.<região>.ingest.monitor.azure.com. */
function hostIngestao(h: string): boolean {
  if (!h.endsWith(SUFIXO_INGESTAO)) return false;
  const rotulos = h.slice(0, -SUFIXO_INGESTAO.length).split(".");
  return rotulos.length === 2 && rotulos.every((r) => rotuloDns(r));
}

function texto(env: Ambiente, nome: string): string | null {
  // eslint-disable-next-line security/detect-object-injection -- nomes fixos deste arquivo
  const v = env[nome]?.trim();
  return v ? v : null;
}

function exigir(env: Ambiente, nome: string, canal: string): string {
  const v = texto(env, nome);
  if (!v) throw new ErroConfigAlertas(`${nome} é obrigatória para ligar o canal ${canal}`);
  return v;
}

function severidade(env: Ambiente, nome: string, padrao: Severidade): Severidade {
  const bruta = texto(env, nome)?.toUpperCase();
  if (!bruta) return padrao;
  if (!SEVERIDADES.includes(bruta as Severidade)) throw new ErroConfigAlertas(`${nome} deve ser BAIXA, MEDIA, ALTA ou CRITICA`);
  return bruta as Severidade;
}

function porta(env: Ambiente, nome: string, padrao: number): number {
  const bruta = texto(env, nome);
  if (!bruta) return padrao;
  if (!/^\d{1,5}$/.test(bruta) || Number(bruta) < 1 || Number(bruta) > 65535) throw new ErroConfigAlertas(`${nome} precisa ser uma porta entre 1 e 65535`);
  return Number(bruta);
}

function host(nome: string, valor: string): string {
  const h = valor.toLowerCase();
  if (!nomeDns(h) && isIP(h) === 0) throw new ErroConfigAlertas(`${nome} precisa ser um nome de host ou um IP, sem protocolo nem porta`);
  return h;
}

/**
 * URL https do destino. `soOrigem`: só esquema, host e porta (APIs que montam o caminho aqui).
 * http só para localhost fora de produção.
 */
function urlHttps(env: Ambiente, nome: string, valor: string, soOrigem: boolean): URL {
  let url: URL;
  try {
    url = new URL(valor);
  } catch {
    throw new ErroConfigAlertas(`${nome} não é uma URL válida`);
  }
  const local = LOCAIS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local && env.NODE_ENV !== "production")) {
    throw new ErroConfigAlertas(`${nome} precisa ser https (http só para localhost fora de produção)`);
  }
  if (url.username || url.password) throw new ErroConfigAlertas(`${nome} não pode ter usuário e senha na URL`);
  if (url.hash) throw new ErroConfigAlertas(`${nome} não pode ter fragmento (#)`);
  if (soOrigem && ((url.pathname !== "/" && url.pathname !== "") || url.search)) throw new ErroConfigAlertas(`${nome} deve ser só o endereço base (https://host), sem caminho nem parâmetros`);
  return url;
}

function email(nome: string, valor: string): string {
  const arroba = valor.lastIndexOf("@");
  const dominio = valor.slice(arroba + 1).toLowerCase();
  const valido = valor.length <= 254 && arroba > 0 && LOCAL_EMAIL.test(valor.slice(0, arroba)) && nomeDns(dominio) && dominio.includes(".") && TLD.test(dominio.slice(dominio.lastIndexOf(".") + 1));
  if (!valido) throw new ErroConfigAlertas(`${nome} tem um e-mail inválido`);
  return valor;
}

function lerWebhook(env: Ambiente, geral: Severidade): CanalWebhook | null {
  const bruta = texto(env, "GW_ALERTA_WEBHOOK_URL");
  if (!bruta) return null;
  const segredo = texto(env, "GW_ALERTA_WEBHOOK_SEGREDO");
  if (segredo && segredo.length < 32) throw new ErroConfigAlertas("GW_ALERTA_WEBHOOK_SEGREDO precisa ter pelo menos 32 caracteres");
  return { canal: "WEBHOOK", url: urlHttps(env, "GW_ALERTA_WEBHOOK_URL", bruta, false), segredo, severidadeMinima: severidade(env, "GW_ALERTA_WEBHOOK_SEVERIDADE_MINIMA", geral) };
}

function lerEmail(env: Ambiente, geral: Severidade): CanalEmail | null {
  const bruto = texto(env, "GW_ALERTA_EMAIL_SMTP_HOST");
  if (!bruto) return null;
  const h = host("GW_ALERTA_EMAIL_SMTP_HOST", bruto);
  const p = porta(env, "GW_ALERTA_EMAIL_SMTP_PORTA", 587);
  const semTls = texto(env, "GW_ALERTA_EMAIL_SMTP_SEM_TLS") === "1";
  if (semTls && !(LOCAIS.has(h) && env.NODE_ENV !== "production")) throw new ErroConfigAlertas("GW_ALERTA_EMAIL_SMTP_SEM_TLS só vale para servidor local fora de produção");
  const usuario = texto(env, "GW_ALERTA_EMAIL_SMTP_USUARIO");
  const senha = texto(env, "GW_ALERTA_EMAIL_SMTP_SENHA");
  if (Boolean(usuario) !== Boolean(senha)) throw new ErroConfigAlertas("GW_ALERTA_EMAIL_SMTP_USUARIO e GW_ALERTA_EMAIL_SMTP_SENHA vão juntos");
  if (usuario && semTls) throw new ErroConfigAlertas("autenticação SMTP sem TLS é recusada");
  const de = email("GW_ALERTA_EMAIL_DE", exigir(env, "GW_ALERTA_EMAIL_DE", "EMAIL"));
  const para = [...new Set(exigir(env, "GW_ALERTA_EMAIL_PARA", "EMAIL").split(/[,;]/).map((s) => s.trim().toLowerCase()).filter(Boolean))].map((e) => email("GW_ALERTA_EMAIL_PARA", e));
  if (para.length === 0 || para.length > MAX_DESTINATARIOS) throw new ErroConfigAlertas(`GW_ALERTA_EMAIL_PARA precisa de 1 a ${MAX_DESTINATARIOS} destinatários`);
  return { canal: "EMAIL", host: h, porta: p, semTls, usuario, senha, de, para, severidadeMinima: severidade(env, "GW_ALERTA_EMAIL_SEVERIDADE_MINIMA", geral) };
}

function lerSentinel(env: Ambiente, geral: Severidade): CanalSentinel | null {
  const bruto = texto(env, "GW_ALERTA_SENTINEL_ENDPOINT");
  if (!bruto) return null;
  const endpoint = urlHttps({ NODE_ENV: "production" }, "GW_ALERTA_SENTINEL_ENDPOINT", bruto, true);
  if (!hostIngestao(endpoint.hostname) || endpoint.port) throw new ErroConfigAlertas("GW_ALERTA_SENTINEL_ENDPOINT precisa ser https://<nome>.<região>.ingest.monitor.azure.com");
  const dcrId = exigir(env, "GW_ALERTA_SENTINEL_DCR_ID", "SENTINEL");
  if (!DCR_ID.test(dcrId)) throw new ErroConfigAlertas("GW_ALERTA_SENTINEL_DCR_ID precisa ser o id imutável da DCR (dcr-<32 hexadecimais>)");
  const stream = texto(env, "GW_ALERTA_SENTINEL_STREAM") ?? "Custom-GovernorWebAlertas_CL";
  if (!STREAM.test(stream)) throw new ErroConfigAlertas("GW_ALERTA_SENTINEL_STREAM precisa ser Custom-<nome>");
  const clientId = texto(env, "GW_AZURE_CLIENT_ID") ?? undefined;
  if (clientId && !GUID.test(clientId)) throw new ErroConfigAlertas("GW_AZURE_CLIENT_ID precisa ser um GUID");
  return { canal: "SENTINEL", endpoint, dcrId, stream, clientId, severidadeMinima: severidade(env, "GW_ALERTA_SENTINEL_SEVERIDADE_MINIMA", geral) };
}

function lerSyslog(env: Ambiente, geral: Severidade): CanalSyslog | null {
  const bruto = texto(env, "GW_ALERTA_SYSLOG_HOST");
  if (!bruto) return null;
  const caPem = texto(env, "GW_ALERTA_SYSLOG_CA_PEM")?.replace(/\\n/g, "\n") ?? null;
  if (caPem && !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/.test(caPem)) throw new ErroConfigAlertas("GW_ALERTA_SYSLOG_CA_PEM precisa ser um certificado PEM");
  const nome = texto(env, "GW_ALERTA_SYSLOG_NOME_SERVIDOR");
  const nomeServidor = nome ? host("GW_ALERTA_SYSLOG_NOME_SERVIDOR", nome) : null;
  if (nomeServidor && isIP(nomeServidor) !== 0) throw new ErroConfigAlertas("GW_ALERTA_SYSLOG_NOME_SERVIDOR precisa ser um nome, não um IP");
  return { canal: "SYSLOG", host: host("GW_ALERTA_SYSLOG_HOST", bruto), porta: porta(env, "GW_ALERTA_SYSLOG_PORTA", 6514), caPem, nomeServidor, severidadeMinima: severidade(env, "GW_ALERTA_SYSLOG_SEVERIDADE_MINIMA", geral) };
}

function lerJira(env: Ambiente, geral: Severidade): CanalJira | null {
  const bruta = texto(env, "GW_ALERTA_JIRA_URL");
  if (!bruta) return null;
  const projeto = exigir(env, "GW_ALERTA_JIRA_PROJETO", "JIRA");
  if (!PROJETO_JIRA.test(projeto)) throw new ErroConfigAlertas("GW_ALERTA_JIRA_PROJETO precisa ser a chave do projeto (ex.: SEG)");
  const tipo = texto(env, "GW_ALERTA_JIRA_TIPO") ?? "Task";
  if (!TIPO_JIRA.test(tipo)) throw new ErroConfigAlertas("GW_ALERTA_JIRA_TIPO tem caracteres inválidos");
  const token = exigir(env, "GW_ALERTA_JIRA_TOKEN", "JIRA");
  if (token.length < 16) throw new ErroConfigAlertas("GW_ALERTA_JIRA_TOKEN parece incompleto");
  return {
    canal: "JIRA",
    url: urlHttps(env, "GW_ALERTA_JIRA_URL", bruta, true),
    email: email("GW_ALERTA_JIRA_EMAIL", exigir(env, "GW_ALERTA_JIRA_EMAIL", "JIRA")),
    token,
    projeto,
    tipo,
    severidadeMinima: severidade(env, "GW_ALERTA_JIRA_SEVERIDADE_MINIMA", geral),
  };
}

function lerServiceNow(env: Ambiente, geral: Severidade): CanalServiceNow | null {
  const bruta = texto(env, "GW_ALERTA_SERVICENOW_URL");
  if (!bruta) return null;
  const usuario = exigir(env, "GW_ALERTA_SERVICENOW_USUARIO", "SERVICENOW");
  if (/[\r\n:]/.test(usuario) || usuario.length > 100) throw new ErroConfigAlertas("GW_ALERTA_SERVICENOW_USUARIO inválido");
  const grupo = texto(env, "GW_ALERTA_SERVICENOW_GRUPO");
  if (grupo && !GRUPO_SNOW.test(grupo)) throw new ErroConfigAlertas("GW_ALERTA_SERVICENOW_GRUPO tem caracteres inválidos");
  return {
    canal: "SERVICENOW",
    url: urlHttps(env, "GW_ALERTA_SERVICENOW_URL", bruta, true),
    usuario,
    senha: exigir(env, "GW_ALERTA_SERVICENOW_SENHA", "SERVICENOW"),
    grupo,
    severidadeMinima: severidade(env, "GW_ALERTA_SERVICENOW_SEVERIDADE_MINIMA", geral),
  };
}

/** Lê e valida a configuração. Sem nenhum canal, os alertas ficam desligados (devolve null). */
export function lerConfigAlertas(env: Ambiente = process.env): ConfigAlertas | null {
  const geral = severidade(env, "GW_ALERTA_SEVERIDADE_MINIMA", "ALTA");
  const canais = [lerWebhook(env, geral), lerEmail(env, geral), lerSentinel(env, geral), lerSyslog(env, geral), lerJira(env, geral), lerServiceNow(env, geral)].filter((c): c is ConfigCanal => c !== null);
  if (canais.length === 0) return null;

  let urlPublica: string | null = null;
  const publica = texto(env, "GW_URL_PUBLICA");
  if (publica) {
    try {
      const u = new URL(publica);
      if (u.protocol === "https:" || (u.protocol === "http:" && LOCAIS.has(u.hostname))) urlPublica = u.origin;
    } catch {
      // link é opcional: sem URL válida, o alerta vai sem link
    }
  }
  return { severidadeMinima: geral, urlPublica, canais };
}

/** Para o log de partida: só o canal, o host e a severidade. Caminhos, usuários e segredos ficam de fora. */
export function descreverCanais(config: ConfigAlertas): { canal: Canal; destino: string; severidadeMinima: Severidade }[] {
  return config.canais.map((c) => {
    const destino =
      c.canal === "WEBHOOK" || c.canal === "JIRA" || c.canal === "SERVICENOW" ? c.url.host
      : c.canal === "SENTINEL" ? c.endpoint.host
      : `${c.host}:${c.porta}`;
    return { canal: c.canal, destino, severidadeMinima: c.severidadeMinima };
  });
}

export function atingeSeveridade(s: Severidade, minima: Severidade): boolean {
  return SEVERIDADES.indexOf(s) >= SEVERIDADES.indexOf(minima);
}
