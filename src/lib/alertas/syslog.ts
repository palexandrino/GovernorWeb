/**
 * Canal SYSLOG: uma mensagem RFC 5424 por alerta, com o conteúdo em CEF (ArcSight Common Event
 * Format, lido por Sentinel/AMA, QRadar, Splunk, Wazuh e afins), sobre TLS (RFC 5425, porta 6514,
 * enquadramento por contagem de octetos). Só TLS: o alerta atravessa a rede e UDP ou TCP sem
 * criptografia permitiriam ler e forjar o aviso.
 *
 * Exceção E9 (docs/security-exceptions.md): o receptor é do próprio cliente, fixo na partida.
 */
// eslint-disable-next-line no-restricted-imports -- único cliente TLS de syslog, preso ao receptor configurado (ver acima)
import { connect, type ConnectionOptions, type TLSSocket } from "node:tls";
import { isIP } from "node:net";
import type { CanalSyslog } from "./config";
import type { ResultadoEnvio } from "./http-saida";
import { resumoDoAlerta, type AlertaParaEnvio } from "./montar";

const TEMPO_LIMITE_MS = 10_000;
/** Facility 10 (security/authorization, "authpriv"). */
const FACILIDADE = 10;
const SEVERIDADE_SYSLOG = new Map([
  ["CRITICA", 2],
  ["ALTA", 3],
  ["MEDIA", 4],
  ["BAIXA", 5],
]);
const SEVERIDADE_CEF = new Map([
  ["CRITICA", 10],
  ["ALTA", 8],
  ["MEDIA", 5],
  ["BAIXA", 3],
]);

/** Campos do cabeçalho CEF: escapa `\` e `|`, e tira quebras de linha. */
function escCabecalho(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}
/** Valores das extensões CEF: escapa `\` e `=`, e quebras viram `\n`. */
function escExtensao(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/=/g, "\\=").replace(/\r\n|\r|\n/g, "\\n");
}

export function mensagemCef(a: AlertaParaEnvio, urlPublica: string | null, versao: string): string {
  const r = resumoDoAlerta(a, urlPublica);
  const ext: [string, string][] = [
    ["rt", String(a.criadoEm.getTime())],
    ["externalId", a.id],
    ["cat", a.origem],
    ["cs1Label", "organizacao"],
    ["cs1", a.organizacaoId],
    ["cs2Label", "categoria"],
    ["cs2", a.categoria],
    ["cs3Label", "severidade"],
    ["cs3", a.severidade],
  ];
  if (r.link) ext.push(["request", r.link]);
  const cabecalho = ["CEF:0", "P.Alexandrino", "GovernorWeb", versao || "0", `${a.origem}:${a.categoria}`, r.titulo, String(SEVERIDADE_CEF.get(a.severidade) ?? 5)].map((c, i) => (i === 0 ? c : escCabecalho(c)));
  return `${cabecalho.join("|")}|${ext.map(([k, v]) => `${k}=${escExtensao(v)}`).join(" ")}`;
}

/** Linha RFC 5424 com enquadramento por contagem de octetos (RFC 5425). */
export function quadroSyslog(a: AlertaParaEnvio, urlPublica: string | null, versao: string, agora: Date): string {
  const pri = FACILIDADE * 8 + (SEVERIDADE_SYSLOG.get(a.severidade) ?? 4);
  // Nome fixo: o nome do contêiner não diz nada ao SIEM e revelaria detalhe interno.
  const linha = `<${pri}>1 ${agora.toISOString()} governorweb GovernorWeb - alerta - ${mensagemCef(a, urlPublica, versao)}`;
  return `${Buffer.byteLength(linha, "utf8")} ${linha}`;
}

type Conectar = (o: ConnectionOptions) => TLSSocket;

export function criarClienteSyslog(canal: CanalSyslog, urlPublica: string | null, versao: string, conectar: Conectar = (o) => connect(o), tempoLimiteMs = TEMPO_LIMITE_MS) {
  return function enviar(alerta: AlertaParaEnvio, agora = new Date()): Promise<ResultadoEnvio> {
    const quadro = quadroSyslog(alerta, urlPublica, versao, agora);
    return new Promise((resolver) => {
      let terminou = false;
      let falha: ResultadoEnvio | null = null;
      const fim = (r: ResultadoEnvio) => {
        if (terminou) return;
        terminou = true;
        clearTimeout(relogio);
        resolver(r);
      };
      const socket = conectar({
        host: canal.host,
        port: canal.porta,
        // SNI só com nome; com IP, o certificado é conferido pelo nome informado ou pelo IP.
        servername: canal.nomeServidor ?? (isIP(canal.host) === 0 ? canal.host : undefined),
        ca: canal.caPem ? [canal.caPem] : undefined,
        minVersion: "TLSv1.2",
        rejectUnauthorized: true,
      });
      // Limite absoluto (não de inatividade): um receptor que pinga um byte por vez não segura a entrega.
      const relogio = setTimeout(() => {
        fim({ ok: false, erro: "tempo esgotado", tempoEsgotado: true });
        socket.destroy();
      }, tempoLimiteMs);
      socket.once("error", (e: NodeJS.ErrnoException) => {
        const codigo = typeof e.code === "string" && /^[A-Z0-9_]{2,60}$/.test(e.code) ? e.code : e.name;
        falha = codigo === "ETIMEDOUT" ? { ok: false, erro: "tempo esgotado", tempoEsgotado: true } : { ok: false, erro: `falha TLS ou de rede (${codigo})` };
        socket.destroy();
      });
      socket.once("secureConnect", () => socket.end(quadro, "utf8"));
      // Só conta como entregue quando a conexão fecha sem erro: no TLS 1.3 a recusa do receptor
      // (mTLS exigido, por exemplo) chega depois do handshake e do envio.
      socket.once("close", (comErro: boolean) => {
        fim(falha ?? (comErro ? { ok: false, erro: "falha TLS ou de rede (conexão encerrada com erro)" } : { ok: true, erro: null }));
      });
    });
  };
}
