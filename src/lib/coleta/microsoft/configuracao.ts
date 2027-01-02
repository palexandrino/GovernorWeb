/**
 * Configuração de segurança do tenant Microsoft (M7): padrões de segurança, acesso condicional,
 * política de autorização (registro de apps, consentimento, convidados), fluxo de consentimento do
 * administrador, métodos de autenticação e validade de senha dos domínios. Só GET no Graph.
 *
 * Permissões: Policy.Read.All (políticas) e Domain.Read.All (domínios). Cada parte sem permissão ou
 * licença vira aviso e fica nula: as regras daquela parte não rodam (sem falso positivo nem negativo).
 * Guarda só o que as regras usam: nenhum usuário ou grupo é identificado (exclusões viram contagem).
 */
import { ErroGraph, ErroPermissaoGraph, type ClienteGraph } from "./graph";
import { texto, type ConfiguracaoMicrosoft, type PoliticaAcessoCondicional } from "../tipos";

type PoliticaAcGraph = {
  id?: string;
  displayName?: string;
  state?: string;
  conditions?: {
    users?: { includeUsers?: string[]; excludeUsers?: string[]; excludeGroups?: string[]; includeRoles?: string[]; excludeRoles?: string[] };
    applications?: { includeApplications?: string[] };
    clientAppTypes?: string[];
    userRiskLevels?: string[];
    signInRiskLevels?: string[];
    authenticationFlows?: { transferMethods?: string };
  };
  grantControls?: { builtInControls?: string[]; authenticationStrength?: { id?: string } | null } | null;
};

const lista = (v: unknown, max = 100): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 100)).slice(0, max) : []);

/** Normaliza uma política de acesso condicional para o que as regras precisam. */
export function normalizarAcessoCondicional(p: PoliticaAcGraph): PoliticaAcessoCondicional | null {
  if (typeof p.id !== "string") return null;
  const u = p.conditions?.users ?? {};
  const clientes = lista(p.conditions?.clientAppTypes);
  const controles = lista(p.grantControls?.builtInControls).map((c) => c.toLowerCase());
  return {
    id: p.id.slice(0, 100),
    nome: texto(p.displayName, 200) ?? "(sem nome)",
    estado: texto(p.state, 60) ?? "desconhecido",
    todosUsuarios: lista(u.includeUsers).includes("All"),
    rolesIncluidas: lista(u.includeRoles).map((r) => r.toLowerCase()),
    exclusoes: lista(u.excludeUsers, 10_000).length + lista(u.excludeGroups, 10_000).length + lista(u.excludeRoles, 10_000).length,
    todosApps: lista(p.conditions?.applications?.includeApplications).includes("All"),
    clientesLegados: clientes.includes("exchangeActiveSync") && clientes.includes("other"),
    bloqueia: controles.includes("block"),
    exigeMfa: controles.includes("mfa"),
    forcaAutenticacao: texto(p.grantControls?.authenticationStrength?.id, 100)?.toLowerCase() ?? null,
    riscoUsuario: lista(p.conditions?.userRiskLevels).map((r) => r.toLowerCase()),
    riscoLogin: lista(p.conditions?.signInRiskLevels).map((r) => r.toLowerCase()),
    fluxoCodigoDispositivo: (texto(p.conditions?.authenticationFlows?.transferMethods, 200) ?? "").split(",").map((x) => x.trim()).includes("deviceCodeFlow"),
  };
}

async function parte<T>(avisos: string[], nome: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (erro) {
    if (erro instanceof ErroPermissaoGraph) {
      avisos.push(`configuração do tenant (${nome}): sem permissão ou licença no tenant`);
      return null;
    }
    // Recurso indisponível no tenant (400/404): a parte fica nula, sem derrubar a coleta de identidade.
    if (erro instanceof ErroGraph && (erro.status === 400 || erro.status === 404)) {
      avisos.push(`configuração do tenant (${nome}): indisponível no tenant`);
      return null;
    }
    throw erro;
  }
}

export async function coletarConfiguracaoMicrosoft(graph: ClienteGraph, avisos: string[]): Promise<ConfiguracaoMicrosoft> {
  const padroes = await parte(avisos, "padrões de segurança", async () => {
    const r = (await graph.obterUm("/v1.0/policies/identitySecurityDefaultsEnforcementPolicy", "padrões de segurança")) as { isEnabled?: unknown };
    return typeof r.isEnabled === "boolean" ? r.isEnabled : null;
  });
  // Acesso condicional exige Entra ID P1: sem licença, o Graph responde 403 e a parte fica nula.
  const acesso = await parte(avisos, "acesso condicional", async () =>
    (await graph.listar<PoliticaAcGraph>("/v1.0/identity/conditionalAccess/policies", "acesso condicional")).map(normalizarAcessoCondicional).filter((x): x is PoliticaAcessoCondicional => x !== null).slice(0, 500),
  );
  const autorizacao = await parte(avisos, "política de autorização", async () => {
    const r = (await graph.obterUm("/v1.0/policies/authorizationPolicy", "política de autorização")) as {
      allowInvitesFrom?: unknown;
      guestUserRoleId?: unknown;
      defaultUserRolePermissions?: { allowedToCreateApps?: unknown; permissionGrantPoliciesAssigned?: unknown };
    };
    return {
      usuariosCriamApps: typeof r.defaultUserRolePermissions?.allowedToCreateApps === "boolean" ? r.defaultUserRolePermissions.allowedToCreateApps : null,
      politicasConsentimento: lista(r.defaultUserRolePermissions?.permissionGrantPoliciesAssigned, 50),
      convitesDe: texto(r.allowInvitesFrom, 60),
      papelConvidado: texto(r.guestUserRoleId, 60)?.toLowerCase() ?? null,
    };
  });
  const fluxo = await parte(avisos, "fluxo de consentimento do administrador", async () => {
    const r = (await graph.obterUm("/v1.0/policies/adminConsentRequestPolicy", "fluxo de consentimento")) as { isEnabled?: unknown };
    return typeof r.isEnabled === "boolean" ? r.isEnabled : null;
  });
  const metodosPolitica = await parte(avisos, "métodos de autenticação", async () => {
    const r = (await graph.obterUm("/v1.0/policies/authenticationMethodsPolicy", "métodos de autenticação")) as {
      policyMigrationState?: unknown;
      authenticationMethodConfigurations?: { id?: unknown; state?: unknown }[];
    };
    return {
      migracao: texto(r.policyMigrationState, 60),
      metodos: (Array.isArray(r.authenticationMethodConfigurations) ? r.authenticationMethodConfigurations : [])
        .filter((m) => typeof m.id === "string")
        .slice(0, 50)
        .map((m) => ({ id: (m.id as string).slice(0, 60), habilitado: m.state === "enabled" })),
    };
  });
  const dominios = await parte(avisos, "domínios", async () =>
    (await graph.listar<{ id?: string; isVerified?: boolean; authenticationType?: string; passwordValidityPeriodInDays?: number | null }>("/v1.0/domains", "domínios"))
      .filter((d) => typeof d.id === "string")
      .slice(0, 500)
      .map((d) => ({
        nome: (d.id as string).toLowerCase().slice(0, 255),
        verificado: d.isVerified === true,
        federado: d.authenticationType === "Federated",
        validadeSenhaDias: typeof d.passwordValidityPeriodInDays === "number" ? d.passwordValidityPeriodInDays : null,
      })),
  );

  return {
    fonte: "MICROSOFT",
    padroesSeguranca: padroes,
    acessoCondicional: acesso,
    autorizacao,
    fluxoConsentimentoAdmin: fluxo,
    metodos: metodosPolitica?.metodos ?? null,
    migracaoMetodos: metodosPolitica?.migracao ?? null,
    dominios,
  };
}
