/**
 * Token do Google por service account com delegação em todo o domínio (JWT bearer).
 * Escopos só de leitura; a chamada sai pelo cliente HTTP somente leitura.
 */
import { assinarJwt, corpoAssercao } from "../jwt";
import type { CredencialGoogle } from "../credenciais";
import { assinarNoGoogle, tokenDaIdentidadeGerenciada, trocarNoSts } from "./federacao";
import { ErroToken, type TokenAcesso } from "../microsoft/token";

export { ESCOPOS_DISPOSITIVOS_GOOGLE, ESCOPOS_GOOGLE, ESCOPOS_POLITICAS_GOOGLE } from "./escopos";
import { ESCOPOS_GOOGLE } from "./escopos";

const ENDPOINT = "https://oauth2.googleapis.com/token";

export async function obterTokenGoogle(
  adminDelegado: string,
  credencial: CredencialGoogle,
  fetchImpl: typeof fetch,
  escopos: readonly string[] = ESCOPOS_GOOGLE,
  opcoes: { fetchIdentidade?: typeof fetch } = {},
): Promise<TokenAcesso> {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adminDelegado)) throw new ErroToken("e-mail do administrador delegado inválido");

  const claims = corpoAssercao(credencial.emailServiceAccount, ENDPOINT, { sub: adminDelegado, scope: escopos.join(" ") });
  const assercao =
    credencial.modo === "chave"
      ? assinarJwt({}, claims, credencial.chavePrivada, "RS256")
      : // Sem chave: identidade gerenciada → STS → signJwt (ver federacao.ts).
        await assinarNoGoogle(
          credencial.emailServiceAccount,
          await trocarNoSts(credencial.audienciaSts, await tokenDaIdentidadeGerenciada(credencial, opcoes.fetchIdentidade), fetchImpl),
          claims,
          fetchImpl,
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
