/**
 * Canal EMAIL: SMTP com TLS obrigatório (465 com TLS direto; nas outras portas, STARTTLS exigido),
 * certificado conferido, TLS 1.2 ou mais novo e limite de tempo em cada etapa. O texto é puro (sem
 * HTML) e não traz dado pessoal: só o que aconteceu e o link para a tela.
 *
 * Exceção E9 (docs/security-exceptions.md): destino do próprio cliente, fixo na partida.
 */
// eslint-disable-next-line no-restricted-imports -- único cliente SMTP, preso ao servidor configurado (ver acima)
import nodemailer from "nodemailer";
import { isIP } from "node:net";
import type { CanalEmail } from "./config";
import type { ResultadoEnvio } from "./http-saida";
import { resumoDoAlerta, textoDoAlerta, type AlertaParaEnvio } from "./montar";

const TEMPO_LIMITE_MS = 10_000;
/** Limite absoluto do envio inteiro (conexão, TLS, autenticação e mensagem). */
const TEMPO_TOTAL_MS = 30_000;

interface Mensagem {
  from: string;
  to: string[];
  subject: string;
  text: string;
  headers: Record<string, string>;
}
export interface TransporteEmail {
  sendMail(m: Mensagem): Promise<unknown>;
  close?(): void;
}

export function criarTransporteSmtp(canal: CanalEmail): TransporteEmail {
  return nodemailer.createTransport({
    host: canal.host,
    port: canal.porta,
    secure: canal.porta === 465,
    requireTLS: !canal.semTls && canal.porta !== 465,
    ignoreTLS: canal.semTls,
    auth: canal.usuario && canal.senha ? { user: canal.usuario, pass: canal.senha } : undefined,
    // SNI só com nome (com IP, o certificado é conferido pelo IP).
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true, ...(isIP(canal.host) === 0 ? { servername: canal.host } : {}) },
    connectionTimeout: TEMPO_LIMITE_MS,
    greetingTimeout: TEMPO_LIMITE_MS,
    socketTimeout: TEMPO_LIMITE_MS,
    // Nada de anexo ou conteúdo lido de arquivo ou URL.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}

/** Motivo curto, sem a resposta do servidor (que pode ecoar endereços). */
function motivoSmtp(e: unknown): ResultadoEnvio {
  const erro = e as { code?: unknown; responseCode?: unknown } | null;
  const codigo = typeof erro?.code === "string" ? erro.code : "";
  if (codigo === "ETIMEDOUT" || codigo === "ETIMEOUT") return { ok: false, erro: "tempo esgotado", tempoEsgotado: true };
  if (typeof erro?.responseCode === "number") return { ok: false, erro: `SMTP ${erro.responseCode}` };
  return { ok: false, erro: `falha SMTP (${/^[A-Z_]{2,20}$/.test(codigo) ? codigo : "erro"})` };
}

class TempoTotalEsgotado extends Error {}

export function criarClienteEmail(canal: CanalEmail, urlPublica: string | null, transporte: TransporteEmail = criarTransporteSmtp(canal), tempoTotalMs = TEMPO_TOTAL_MS) {
  return async function enviar(alerta: AlertaParaEnvio): Promise<ResultadoEnvio> {
    const { assunto } = resumoDoAlerta(alerta, urlPublica);
    let relogio: NodeJS.Timeout | undefined;
    // Os tempos do nodemailer são de inatividade; este é o limite do envio inteiro.
    const limite = new Promise<never>((_, rejeitar) => {
      relogio = setTimeout(() => rejeitar(new TempoTotalEsgotado()), tempoTotalMs);
    });
    try {
      await Promise.race([
        transporte.sendMail({
          from: canal.de,
          to: canal.para,
          subject: assunto,
          text: textoDoAlerta(alerta, urlPublica),
          headers: { "X-GovernorWeb-Id": alerta.id },
        }),
        limite,
      ]);
      return { ok: true, erro: null };
    } catch (e) {
      if (e instanceof TempoTotalEsgotado) {
        // Derruba a conexão pendurada; o próximo envio abre outra.
        transporte.close?.();
        return { ok: false, erro: "tempo esgotado", tempoEsgotado: true };
      }
      return motivoSmtp(e);
    } finally {
      clearTimeout(relogio);
    }
  };
}
