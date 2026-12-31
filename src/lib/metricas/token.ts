/**
 * Tokens de API da ponte com o GRCWeb: `gwm_<8 caracteres>_<43 caracteres>`.
 *
 * O prefixo (gwm_ + 8) identifica o token na tela e no log. O resto são 32 bytes aleatórios em
 * base64url. O banco guarda só o SHA-256 do token inteiro: com 256 bits de entropia, hash simples
 * basta (não é senha escolhida por pessoa) e permite a busca por índice.
 */
import { createHash, randomBytes } from "node:crypto";

const ALFANUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/** Validades aceitas na criação, em dias (o banco limita a 366). */
export const VALIDADES_TOKEN = [30, 90, 180, 365] as const;

export const FORMATO_TOKEN = /^gwm_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{43}$/;

export function gerarToken(): { token: string; prefixo: string; hash: Buffer } {
  // Rejeição de bytes ≥ 248 para não enviesar a escolha entre 62 caracteres.
  let id = "";
  while (id.length < 8) {
    for (const b of randomBytes(16)) {
      if (b < 248 && id.length < 8) id += ALFANUM.charAt(b % 62);
    }
  }
  const prefixo = `gwm_${id}`;
  const token = `${prefixo}_${randomBytes(32).toString("base64url")}`;
  return { token, prefixo, hash: hashDoToken(token) };
}

export function hashDoToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

/** Token do cabeçalho Authorization (Bearer), só se tiver o formato exato. */
export function tokenDoCabecalho(autorizacao: string | null): string | null {
  // O nome do esquema não diferencia maiúsculas (RFC 7235).
  const m = /^Bearer ([^\s]+)$/i.exec(autorizacao ?? "");
  const token = m?.[1];
  return token && FORMATO_TOKEN.test(token) ? token : null;
}
