/**
 * Federação de identidade de carga de trabalho com o Google, sem chave de service account (#21).
 *
 *  1. A identidade gerenciada do coletor no Azure pega um token do Entra ID para o recurso
 *     (Application ID URI) que o provedor do pool do Google aceita como audiência.
 *  2. O STS do Google troca esse token por um token federado (OAuth 2.0 token exchange).
 *  3. Com o token federado, o IAM Credentials assina a asserção da delegação em todo o domínio
 *     (signJwt) usando a chave gerenciada pelo próprio Google: nenhuma chave sai de lá.
 *
 * Os passos 2 e 3 saem pelo cliente HTTP somente leitura (allowlist valida o payload do signJwt).
 * O passo 1 fala só com o endpoint local de identidade da plataforma (Container Apps ou IMDS).
 */
import { ErroToken } from "../microsoft/token";
import type { CredencialGoogleFederada } from "../credenciais";

const TEMPO_LIMITE_MS = 10_000;
const SERVICE_ACCOUNT = /^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/;

/** Endpoint de identidade aceito: só os locais da plataforma Azure, nunca um host externo. */
function endpointIdentidade(): { url: URL; cabecalhos: Record<string, string>; versao: string } {
  const endpoint = process.env.IDENTITY_ENDPOINT;
  const cabecalho = process.env.IDENTITY_HEADER;
  if (endpoint && cabecalho) {
    // Container Apps (alvo de referência): endpoint local injetado pela plataforma.
    const url = new URL(endpoint);
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      throw new ErroToken("IDENTITY_ENDPOINT fora do host local da plataforma");
    }
    return { url, cabecalhos: { "X-IDENTITY-HEADER": cabecalho }, versao: "2019-08-01" };
  }
  // Máquina virtual: IMDS.
  return { url: new URL("http://169.254.169.254/metadata/identity/oauth2/token"), cabecalhos: { Metadata: "true" }, versao: "2018-02-01" };
}

/** Passo 1: token do Entra ID emitido para a identidade gerenciada do coletor. */
// Exceção E7 (docs/security-exceptions.md): o endpoint de identidade é local da plataforma
// (host conferido em endpointIdentidade) e não fala com nenhum tenant monitorado, então não passa
// pela allowlist somente leitura.
// eslint-disable-next-line no-restricted-globals
export async function tokenDaIdentidadeGerenciada(credencial: CredencialGoogleFederada, fetchIdentidade: typeof fetch = fetch): Promise<string> {
  const { url, cabecalhos, versao } = endpointIdentidade();
  url.searchParams.set("api-version", versao);
  url.searchParams.set("resource", credencial.recursoEntra);
  if (credencial.clientIdIdentidade) url.searchParams.set("client_id", credencial.clientIdIdentidade);
  const resposta = await fetchIdentidade(url.toString(), {
    method: "GET",
    headers: { ...cabecalhos, accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
  }).catch(() => null);
  const json = (await resposta?.json().catch(() => ({}))) as { access_token?: string } | undefined;
  if (!resposta?.ok || !json?.access_token) throw new ErroToken("a identidade gerenciada do coletor não obteve token do Entra ID (o coletor está no Azure com identidade atribuída?)");
  return json.access_token;
}

/** Passo 2: troca no STS do Google. */
export async function trocarNoSts(audiencia: string, tokenEntra: string, fetchImpl: typeof fetch): Promise<string> {
  const corpo = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    audience: audiencia,
    scope: "https://www.googleapis.com/auth/cloud-platform",
    requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    subject_token: tokenEntra,
  });
  const resposta = await fetchImpl("https://sts.googleapis.com/v1/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: corpo.toString(),
  });
  const json = (await resposta.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!resposta.ok || !json.access_token) {
    throw new ErroToken(
      json.error === "invalid_grant"
        ? "o STS do Google recusou o token do Entra (confira emissor, audiência e mapeamento do provedor do pool)"
        : "o STS do Google recusou a troca de token",
    );
  }
  return json.access_token;
}

/** Passo 3: a service account assina a asserção (chave gerenciada pelo Google). */
export async function assinarNoGoogle(emailServiceAccount: string, tokenFederado: string, assercao: Record<string, unknown>, fetchImpl: typeof fetch): Promise<string> {
  // O e-mail vai no caminho da URL: aceito só no formato de service account, sem escape nenhum.
  if (!SERVICE_ACCOUNT.test(emailServiceAccount)) throw new ErroToken("e-mail da service account fora do formato");
  const resposta = await fetchImpl(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${emailServiceAccount}:signJwt`, {
    method: "POST",
    headers: { authorization: `Bearer ${tokenFederado}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ payload: JSON.stringify(assercao) }),
  });
  const json = (await resposta.json().catch(() => ({}))) as { signedJwt?: string };
  if (!resposta.ok || !json.signedJwt) {
    throw new ErroToken(
      resposta.status === 403
        ? "a identidade federada não pode assinar pela service account (falta a permissão iam.serviceAccounts.signJwt, papel customizado ou Service Account Token Creator, na service account)"
        : "o IAM Credentials recusou a assinatura da asserção",
    );
  }
  return json.signedJwt;
}
