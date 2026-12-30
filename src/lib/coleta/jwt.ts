/**
 * Assinatura de JWT para obtenção de token (client assertion da Microsoft e
 * JWT bearer do Google). Só assina; quem envia é o cliente HTTP somente leitura.
 */
import { createSign, randomUUID, type KeyObject } from "node:crypto";
import { constants } from "node:crypto";

type Algoritmo = "PS256" | "RS256";

const b64url = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");

export function assinarJwt(
  cabecalhoExtra: Record<string, string>,
  corpo: Record<string, string | number>,
  chave: KeyObject,
  algoritmo: Algoritmo,
): string {
  const cabecalho = { alg: algoritmo, typ: "JWT", ...cabecalhoExtra };
  const entrada = `${b64url(cabecalho)}.${b64url(corpo)}`;
  const assinador = createSign("RSA-SHA256");
  assinador.update(entrada);
  const assinatura =
    algoritmo === "PS256"
      ? assinador.sign({ key: chave, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST })
      : assinador.sign(chave);
  return `${entrada}.${assinatura.toString("base64url")}`;
}

/** Corpo padrão de uma asserção de curta duração (5 minutos). */
export function corpoAssercao(emissor: string, publico: string, extra: Record<string, string> = {}) {
  const agora = Math.floor(Date.now() / 1000);
  return { iss: emissor, aud: publico, iat: agora, nbf: agora, exp: agora + 300, jti: randomUUID(), ...extra };
}
