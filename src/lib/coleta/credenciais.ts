/**
 * Credenciais da PLATAFORMA para acessar os tenants monitorados.
 *
 * Nada disto fica no banco (regra inegociável nº 2). Em produção, os valores vêm do
 * Key Vault como variáveis de ambiente; localmente, do .env.
 *
 *  - Microsoft: app registration multi-tenant do GovernorWeb com CERTIFICADO
 *    (sem client secret). Cada tenant monitorado aprova o consentimento do app.
 *  - Google: service account com delegação em todo o domínio e escopos `.readonly`.
 *    A chave privada fica fora do banco (Key Vault). Federação de identidade de carga
 *    de trabalho está registrada como evolução em docs/security-exceptions.md.
 */
import { createHash, createPrivateKey, X509Certificate, type KeyObject } from "node:crypto";

export interface CredencialMicrosoft {
  clientId: string;
  chavePrivada: KeyObject;
  /** Impressão digital SHA-256 do certificado, em base64url (cabeçalho x5t#S256). */
  x5tS256: string;
}

export interface CredencialGoogle {
  emailServiceAccount: string;
  chavePrivada: KeyObject;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ler(nome: string): string | undefined {
  // eslint-disable-next-line security/detect-object-injection -- `nome` é sempre uma constante deste arquivo
  const valor = process.env[nome];
  return valor && valor.trim() !== "" ? valor : undefined;
}

/** PEM vindo de variável de ambiente pode chegar com "\n" literal; normaliza. */
function pem(valor: string): string {
  return valor.includes("\\n") ? valor.replace(/\\n/g, "\n") : valor;
}

export class ErroCredencial extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroCredencial";
  }
}

export function credencialMicrosoft(): CredencialMicrosoft {
  const clientId = ler("GW_MS_CLIENT_ID");
  const certificado = ler("GW_MS_CERT_PEM");
  const chave = ler("GW_MS_KEY_PEM");
  if (!clientId || !certificado || !chave) {
    throw new ErroCredencial("Conector Microsoft sem credencial: defina GW_MS_CLIENT_ID, GW_MS_CERT_PEM e GW_MS_KEY_PEM.");
  }
  if (!GUID.test(clientId)) throw new ErroCredencial("GW_MS_CLIENT_ID precisa ser um GUID.");

  const cert = new X509Certificate(pem(certificado));
  const chavePrivada = createPrivateKey(pem(chave));
  // O certificado e a chave precisam formar um par: falha cedo, em vez de no token.
  if (!cert.checkPrivateKey(chavePrivada)) throw new ErroCredencial("GW_MS_KEY_PEM não corresponde ao certificado.");
  if (new Date(cert.validTo).getTime() < Date.now()) throw new ErroCredencial("Certificado do conector Microsoft vencido.");

  const x5tS256 = createHash("sha256").update(cert.raw).digest("base64url");
  return { clientId, chavePrivada, x5tS256 };
}

export function credencialGoogle(): CredencialGoogle {
  const email = ler("GW_GOOGLE_SA_EMAIL");
  const chave = ler("GW_GOOGLE_SA_KEY_PEM");
  if (!email || !chave) {
    throw new ErroCredencial("Conector Google sem credencial: defina GW_GOOGLE_SA_EMAIL e GW_GOOGLE_SA_KEY_PEM.");
  }
  if (!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)) {
    throw new ErroCredencial("GW_GOOGLE_SA_EMAIL precisa ser o e-mail de uma service account (…@….iam.gserviceaccount.com).");
  }
  return { emailServiceAccount: email, chavePrivada: createPrivateKey(pem(chave)) };
}

export function ehGuid(valor: string): boolean {
  return GUID.test(valor);
}
