/**
 * Token de aplicação do Microsoft Graph por certificado (client credentials com
 * client assertion assinada). Sem client secret e sem SDK: a chamada sai pelo
 * cliente HTTP somente leitura, como todo acesso a tenant monitorado.
 */
import { assinarJwt, corpoAssercao } from "../jwt";
import { ehGuid, type CredencialMicrosoft } from "../credenciais";

export interface TokenAcesso {
  valor: string;
  expiraEm: number;
}

export class ErroToken extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroToken";
  }
}

/** Códigos AADSTS mais comuns, traduzidos para o operador (sem repassar a resposta crua). */
function explicarErro(codigo: string | undefined): string {
  if (!codigo) return "o Entra ID recusou o pedido de token";
  if (codigo.includes("AADSTS700016")) return "o app do GovernorWeb não existe neste tenant: falta o consentimento do administrador";
  if (codigo.includes("AADSTS65001") || codigo.includes("AADSTS650051")) return "falta o consentimento do administrador para as permissões";
  if (codigo.includes("AADSTS700027") || codigo.includes("AADSTS700024")) return "certificado não aceito pelo app (verifique o certificado carregado no app registration)";
  if (codigo.includes("AADSTS90002")) return "tenant não encontrado";
  return "o Entra ID recusou o pedido de token";
}

/** Recurso do Azure DevOps no Entra ID (o mesmo para toda organização). */
export const ESCOPO_DEVOPS = "499b84ac-1321-427f-aa17-267ca6975798/.default";
const ESCOPO_GRAPH = "https://graph.microsoft.com/.default";

/**
 * Token de app (client credentials com certificado). `escopo` só aceita os dois recursos
 * que o GovernorWeb lê: Graph e Azure DevOps.
 */
export async function obterTokenGraph(
  tenantId: string,
  credencial: CredencialMicrosoft,
  fetchImpl: typeof fetch,
  escopo: typeof ESCOPO_GRAPH | typeof ESCOPO_DEVOPS = ESCOPO_GRAPH,
): Promise<TokenAcesso> {
  if (!ehGuid(tenantId)) throw new ErroToken("ID do tenant inválido (use o GUID, não o domínio)");

  const endpoint = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;
  const assercao = assinarJwt(
    { "x5t#S256": credencial.x5tS256 },
    corpoAssercao(credencial.clientId, endpoint, { sub: credencial.clientId }),
    credencial.chavePrivada,
    "PS256",
  );

  const corpo = new URLSearchParams({
    client_id: credencial.clientId,
    scope: escopo,
    grant_type: "client_credentials",
    client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
    client_assertion: assercao,
  });

  const resposta = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: corpo.toString(),
  });
  const json = (await resposta.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_codes?: number[] };
  if (!resposta.ok || !json.access_token) {
    throw new ErroToken(explicarErro(json.error_codes?.map((c) => `AADSTS${c}`).join(",")));
  }
  return { valor: json.access_token, expiraEm: Date.now() + (json.expires_in ?? 3600) * 1000 };
}
