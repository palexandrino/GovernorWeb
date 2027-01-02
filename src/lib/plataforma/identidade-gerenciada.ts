/**
 * Token do Entra ID para a identidade gerenciada do coletor (Container Apps ou VM).
 *
 * Usado na federação com o Google (#21) e na gravação da âncora de auditoria no Blob (E1).
 * Exceção E7 (docs/security-exceptions.md): o endpoint é local da plataforma (host conferido em
 * endpointIdentidade) e não fala com nenhum tenant monitorado, então não passa pela allowlist
 * somente leitura.
 */
import { ErroToken } from "@/lib/coleta/microsoft/token";

const TEMPO_LIMITE_MS = 10_000;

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

/** Token do Entra ID emitido para a identidade gerenciada, com a audiência `recurso`. */
// Exceção E7: endpoint local da plataforma (host conferido em endpointIdentidade).
// eslint-disable-next-line no-restricted-globals
export async function tokenIdentidadeGerenciada(recurso: string, clientId: string | undefined, fetchIdentidade: typeof fetch = fetch): Promise<string> {
  return (await tokenIdentidadeGerenciadaComValidade(recurso, clientId, fetchIdentidade)).token;
}

/** Como tokenIdentidadeGerenciada, com o vencimento informado pela plataforma (ms desde 1970; null se não veio). */
// eslint-disable-next-line no-restricted-globals
export async function tokenIdentidadeGerenciadaComValidade(recurso: string, clientId: string | undefined, fetchIdentidade: typeof fetch = fetch): Promise<{ token: string; expiraEm: number | null }> {
  const { url, cabecalhos, versao } = endpointIdentidade();
  url.searchParams.set("api-version", versao);
  url.searchParams.set("resource", recurso);
  if (clientId) url.searchParams.set("client_id", clientId);
  const resposta = await fetchIdentidade(url.toString(), {
    method: "GET",
    headers: { ...cabecalhos, accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
  }).catch(() => null);
  const json = (await resposta?.json().catch(() => ({}))) as { access_token?: string; expires_on?: unknown } | undefined;
  if (!resposta?.ok || !json?.access_token) throw new ErroToken("a identidade gerenciada do coletor não obteve token do Entra ID (o coletor está no Azure com identidade atribuída?)");
  const expira = Number(json.expires_on);
  return { token: json.access_token, expiraEm: Number.isFinite(expira) && expira > 0 ? expira * 1000 : null };
}
