/**
 * Token do Google por service account com delegação em todo o domínio (JWT bearer).
 * Escopos só de leitura; a chamada sai pelo cliente HTTP somente leitura.
 */
import { assinarJwt, corpoAssercao } from "../jwt";
import type { CredencialGoogle } from "../credenciais";
import { ErroToken, type TokenAcesso } from "../microsoft/token";

/** Escopos pedidos ao Workspace. Toda mudança aqui precisa entrar em docs/permissions.md. */
export const ESCOPOS_GOOGLE = [
  "https://www.googleapis.com/auth/admin.directory.user.readonly",
  "https://www.googleapis.com/auth/admin.directory.group.readonly",
  "https://www.googleapis.com/auth/admin.directory.group.member.readonly",
  "https://www.googleapis.com/auth/admin.directory.rolemanagement.readonly",
  "https://www.googleapis.com/auth/admin.reports.audit.readonly",
] as const;

/**
 * Escopos de devices (issue #19), pedidos num token SEPARADO: se o administrador ainda não
 * autorizou esses escopos na delegação, só o inventário de devices fica de fora (vira aviso),
 * sem derrubar a coleta de identidade.
 */
export const ESCOPOS_DISPOSITIVOS_GOOGLE = [
  "https://www.googleapis.com/auth/admin.directory.device.mobile.readonly",
  "https://www.googleapis.com/auth/admin.directory.device.chromeos.readonly",
] as const;

const ENDPOINT = "https://oauth2.googleapis.com/token";

export async function obterTokenGoogle(
  adminDelegado: string,
  credencial: CredencialGoogle,
  fetchImpl: typeof fetch,
  escopos: readonly string[] = ESCOPOS_GOOGLE,
): Promise<TokenAcesso> {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adminDelegado)) throw new ErroToken("e-mail do administrador delegado inválido");

  const assercao = assinarJwt(
    {},
    corpoAssercao(credencial.emailServiceAccount, ENDPOINT, { sub: adminDelegado, scope: escopos.join(" ") }),
    credencial.chavePrivada,
    "RS256",
  );
  const corpo = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: assercao });

  const resposta = await fetchImpl(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: corpo.toString(),
  });
  const json = (await resposta.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!resposta.ok || !json.access_token) {
    const motivo =
      json.error === "unauthorized_client"
        ? "a delegação em todo o domínio não autoriza esta service account ou estes escopos"
        : json.error === "invalid_grant"
          ? "administrador delegado inválido ou sem privilégio de admin"
          : "o Google recusou o pedido de token";
    throw new ErroToken(motivo);
  }
  return { valor: json.access_token, expiraEm: Date.now() + (json.expires_in ?? 3600) * 1000 };
}
