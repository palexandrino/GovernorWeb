/**
 * Cifragem simétrica (AES-256-GCM) para segredos guardados no banco.
 *
 * Formato: enc:v2:<id da chave>:<iv base64>:<tag base64>:<dados base64>
 *
 *  - O id da chave (8 hex do SHA-256 da chave) permite rotação: um valor cifrado
 *    com outra chave é recusado de forma explícita.
 *  - O `contexto` entra como dado associado (AAD): o valor de um operador não
 *    decifra se for copiado para a linha de outro.
 *  - IV de 12 bytes e tag de 16 bytes são exigidos na decifragem (tag truncada é recusada).
 */
import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSAO = "enc:v2:";
const TAMANHO_IV = 12;
const TAMANHO_TAG = 16;

export function idDaChave(chave: Buffer): string {
  return createHash("sha256").update(chave).digest("hex").slice(0, 8);
}

export function cifrar(texto: string, chave: Buffer, contexto: string): string {
  const iv = randomBytes(TAMANHO_IV);
  const cifra = createCipheriv("aes-256-gcm", chave, iv, { authTagLength: TAMANHO_TAG });
  cifra.setAAD(Buffer.from(contexto, "utf8"));
  const dados = Buffer.concat([cifra.update(texto, "utf8"), cifra.final()]);
  const tag = cifra.getAuthTag();
  return `${VERSAO}${idDaChave(chave)}:${iv.toString("base64")}:${tag.toString("base64")}:${dados.toString("base64")}`;
}

/** Lança erro se o valor foi adulterado, se a chave é outra ou se o contexto não confere. */
export function decifrar(valor: string, chave: Buffer, contexto: string): string {
  if (!valor.startsWith(VERSAO)) throw new Error("Formato de valor cifrado desconhecido.");
  const partes = valor.slice(VERSAO.length).split(":");
  if (partes.length !== 4) throw new Error("Valor cifrado malformado.");
  const [kid, ivB64, tagB64, dadosB64] = partes as [string, string, string, string];

  if (kid !== idDaChave(chave)) throw new Error("Valor cifrado com outra chave.");
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  if (iv.length !== TAMANHO_IV || tag.length !== TAMANHO_TAG) throw new Error("Valor cifrado malformado.");

  const decifra = createDecipheriv("aes-256-gcm", chave, iv, { authTagLength: TAMANHO_TAG });
  decifra.setAAD(Buffer.from(contexto, "utf8"));
  decifra.setAuthTag(tag);
  return Buffer.concat([decifra.update(Buffer.from(dadosB64, "base64")), decifra.final()]).toString("utf8");
}
