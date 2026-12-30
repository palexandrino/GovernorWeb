/**
 * Conector Microsoft (Entra ID e M365): lê o diretório e os logs pelo Graph e
 * entrega o snapshot comum. Só GET; nada é criado ou alterado no tenant.
 *
 * Partes que dependem de licença (Entra ID P1/P2) ou de permissão opcional não
 * derrubam a coleta: viram aviso no resumo e o restante segue.
 */
import { ErroPermissaoGraph, type ClienteGraph } from "./graph";
import {
  data,
  emailOuNulo,
  ipOuNulo,
  texto,
  type ContaColetada,
  type EventoColetado,
  type GrupoColetado,
  type LicencaColetada,
  type PapelColetado,
  type Snapshot,
  type TipoGrupo,
} from "../tipos";

/**
 * Roles do Entra tratadas como privilegiadas (IDs de template, iguais em todo tenant).
 * Base: lista de roles altamente privilegiadas da CISA SCuBA (MS.AAD.7) e as que
 * permitem elevar acesso ou ler dados sensíveis em massa.
 */
export const ROLES_PRIVILEGIADAS: Readonly<Record<string, string>> = {
  "62e90394-69f5-4237-9190-012177145e10": "Global Administrator",
  "e8611ab8-c189-46e8-94e1-60213ab1f814": "Privileged Role Administrator",
  "7be44c8a-adaf-4e2a-84d6-ab2649e08a13": "Privileged Authentication Administrator",
  "194ae4cb-b126-40b2-bd5b-6091b380977d": "Security Administrator",
  "fe930be7-5e62-47db-91af-98c3a49a38b1": "User Administrator",
  "29232cdf-9323-42fd-ade2-1d097af3e4de": "Exchange Administrator",
  "f28a1f50-f6e7-4571-818b-6a12f2af6b6c": "SharePoint Administrator",
  "8ac3fc64-6eca-42ea-9e69-59f4c7b60eb2": "Hybrid Identity Administrator",
  "9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3": "Application Administrator",
  "158c047a-c907-4556-b7ef-446551a6b5f7": "Cloud Application Administrator",
  "b1be1c3e-b65d-4f19-8427-f6fa0d97feb9": "Conditional Access Administrator",
  "c4e39bd9-1100-46d3-8c65-fb160da0071f": "Authentication Administrator",
  "3a2c62db-5318-420d-8d74-23affee5d9d5": "Intune Administrator",
};
export const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";
const MAPA_PRIVILEGIADAS = new Map(Object.entries(ROLES_PRIVILEGIADAS));

/** Métodos de MFA resistentes a phishing (nomes do relatório userRegistrationDetails). */
const METODOS_RESISTENTES = new Set([
  "fido2SecurityKey",
  "windowsHelloForBusiness",
  "passKeyDeviceBound",
  "passKeyDeviceBoundAuthenticator",
  "passKeyDeviceBoundWindowsHello",
  "x509CertificateMultiFactor",
]);

type UsuarioGraph = {
  id: string;
  displayName?: string;
  userPrincipalName?: string;
  mail?: string;
  accountEnabled?: boolean;
  userType?: string;
  employeeId?: string;
  department?: string;
  jobTitle?: string;
  createdDateTime?: string;
  onPremisesSyncEnabled?: boolean;
  signInActivity?: { lastSignInDateTime?: string; lastNonInteractiveSignInDateTime?: string };
  assignedLicenses?: { skuId?: string }[];
};

const CAMPOS_USUARIO =
  "id,displayName,userPrincipalName,mail,accountEnabled,userType,employeeId,department,jobTitle,createdDateTime,onPremisesSyncEnabled,assignedLicenses";

/** Erros de permissão viram aviso; os demais continuam derrubando a coleta. */
async function opcional<T>(avisos: string[], parte: string, fn: () => Promise<T>, padrao: T): Promise<T> {
  try {
    return await fn();
  } catch (erro) {
    if (erro instanceof ErroPermissaoGraph) {
      avisos.push(`${parte}: sem permissão ou licença no tenant`);
      return padrao;
    }
    throw erro;
  }
}

function maisRecente(...datas: (Date | null)[]): Date | null {
  const validas = datas.filter((d): d is Date => d !== null);
  return validas.length ? new Date(Math.max(...validas.map((d) => d.getTime()))) : null;
}

function tipoGrupo(g: { groupTypes?: string[]; securityEnabled?: boolean; mailEnabled?: boolean }): TipoGrupo {
  if (g.groupTypes?.includes("Unified")) return "MICROSOFT_365";
  if (g.securityEnabled) return "SEGURANCA";
  if (g.mailEnabled) return "DISTRIBUICAO";
  return "OUTRO";
}

export interface OpcoesColetaMicrosoft {
  /** Início da janela de eventos (logins e auditoria). */
  eventosDesde: Date;
  /** Limite de grupos cujos membros são lidos (uma chamada por grupo). */
  maxGruposComMembros?: number;
}

export async function coletarMicrosoft(graph: ClienteGraph, opcoes: OpcoesColetaMicrosoft): Promise<Snapshot> {
  const avisos: string[] = [];

  // ── Usuários (último login exige AuditLog.Read.All e Entra ID P1) ─────────
  let usuarios = await opcional<UsuarioGraph[] | null>(
    avisos,
    "último login dos usuários",
    () => graph.listar<UsuarioGraph>(`/v1.0/users?$select=${CAMPOS_USUARIO},signInActivity&$top=999`, "usuários"),
    null,
  );
  usuarios ??= await graph.listar<UsuarioGraph>(`/v1.0/users?$select=${CAMPOS_USUARIO}&$top=999`, "usuários");

  // ── MFA (relatório de registro de métodos; exige AuditLog.Read.All e P1) ──
  const registroMfa = await opcional(
    avisos,
    "registro de MFA",
    () =>
      graph.listar<{ id: string; isMfaRegistered?: boolean; methodsRegistered?: string[] }>(
        "/v1.0/reports/authenticationMethods/userRegistrationDetails?$select=id,isMfaRegistered,methodsRegistered&$top=999",
        "registro de MFA",
      ),
    [],
  );
  const mfaPorUsuario = new Map(registroMfa.map((r) => [r.id, r]));

  const contas: ContaColetada[] = usuarios.map((u) => {
    const mfa = mfaPorUsuario.get(u.id);
    const metodos = (mfa?.methodsRegistered ?? []).filter((m) => typeof m === "string").slice(0, 20).map((m) => m.slice(0, 60));
    return {
      idExterno: u.id,
      login: texto(u.userPrincipalName, 320)?.toLowerCase() ?? null,
      email: emailOuNulo(u.mail) ?? (u.userType === "Guest" ? null : emailOuNulo(u.userPrincipalName)),
      nomeExibicao: texto(u.displayName, 300),
      tipo: u.userType === "Guest" ? "CONVIDADO" : "USUARIO",
      habilitada: typeof u.accountEnabled === "boolean" ? u.accountEnabled : null,
      ultimoLoginEm: maisRecente(data(u.signInActivity?.lastSignInDateTime), data(u.signInActivity?.lastNonInteractiveSignInDateTime)),
      criadaNaOrigemEm: data(u.createdDateTime),
      matricula: texto(u.employeeId, 100),
      departamento: texto(u.department, 200),
      cargo: texto(u.jobTitle, 200),
      mfaRegistrado: mfa ? mfa.isMfaRegistered === true : null,
      mfaResistentePhishing: mfa ? metodos.some((m) => METODOS_RESISTENTES.has(m)) : null,
      mfaMetodos: metodos,
      dados: { sincronizadaDoAd: u.onPremisesSyncEnabled === true },
    };
  });
  const idsContas = new Set(contas.map((c) => c.idExterno));

  // ── Licenças ──────────────────────────────────────────────────────────────
  const skus = await opcional(
    avisos,
    "nomes das licenças",
    () => graph.listar<{ skuId: string; skuPartNumber?: string }>("/v1.0/subscribedSkus?$select=skuId,skuPartNumber", "licenças"),
    [],
  );
  const nomeSku = new Map(skus.map((s) => [s.skuId, texto(s.skuPartNumber, 200) ?? s.skuId]));
  const licencas: LicencaColetada[] = usuarios.flatMap((u) =>
    (u.assignedLicenses ?? [])
      .filter((l): l is { skuId: string } => typeof l.skuId === "string")
      .map((l) => ({ contaIdExterno: u.id, skuId: l.skuId.slice(0, 100), skuNome: nomeSku.get(l.skuId) ?? l.skuId.slice(0, 200) })),
  );

  // ── Grupos e membros ──────────────────────────────────────────────────────
  const gruposGraph = await graph.listar<{ id: string; displayName?: string; mail?: string; groupTypes?: string[]; securityEnabled?: boolean; mailEnabled?: boolean }>(
    "/v1.0/groups?$select=id,displayName,mail,groupTypes,securityEnabled,mailEnabled&$top=999",
    "grupos",
  );
  const limiteGrupos = opcoes.maxGruposComMembros ?? 500;
  if (gruposGraph.length > limiteGrupos) avisos.push(`membros lidos só nos primeiros ${limiteGrupos} grupos`);
  const grupos: GrupoColetado[] = [];
  for (const [indice, g] of gruposGraph.entries()) {
    const membros =
      indice < limiteGrupos
        ? (await graph.listar<{ id: string }>(`/v1.0/groups/${encodeURIComponent(g.id)}/members/microsoft.graph.user?$select=id&$top=999`, "membros de grupo"))
            .map((m) => m.id)
            .filter((id) => idsContas.has(id))
        : [];
    grupos.push({ idExterno: g.id, nome: texto(g.displayName, 300) ?? g.id, email: emailOuNulo(g.mail), tipo: tipoGrupo(g), membros });
  }

  // ── Roles do diretório (ativas e elegíveis no PIM) ────────────────────────
  const definicoes = await graph.listar<{ id: string; displayName?: string; templateId?: string }>(
    "/v1.0/roleManagement/directory/roleDefinitions?$select=id,displayName,templateId",
    "definições de roles",
  );
  const definicao = new Map(definicoes.map((d) => [d.id, d]));
  const papel = (roleId: string) => {
    const d = definicao.get(roleId);
    const template = d?.templateId ?? roleId;
    return { id: template, nome: texto(d?.displayName, 300) ?? MAPA_PRIVILEGIADAS.get(template) ?? template, privilegiado: MAPA_PRIVILEGIADAS.has(template) };
  };

  const ativas = await graph.listar<{ principalId: string; roleDefinitionId: string; directoryScopeId?: string }>(
    "/v1.0/roleManagement/directory/roleAssignments?$select=principalId,roleDefinitionId,directoryScopeId",
    "atribuições de roles",
  );
  const elegiveis = await opcional(
    avisos,
    "roles elegíveis (PIM)",
    () =>
      graph.listar<{ principalId: string; roleDefinitionId: string; directoryScopeId?: string; scheduleInfo?: { expiration?: { endDateTime?: string } } }>(
        "/v1.0/roleManagement/directory/roleEligibilitySchedules?$select=principalId,roleDefinitionId,directoryScopeId,scheduleInfo",
        "roles elegíveis",
      ),
    [],
  );

  const papeis: PapelColetado[] = [];
  const vistos = new Set<string>();
  const adicionarPapel = (a: { principalId: string; roleDefinitionId: string; directoryScopeId?: string }, atribuicao: "ATIVA" | "ELEGIVEL", terminaEm: Date | null) => {
    // Só contas de usuário: atribuições a grupos e service principals ficam para a Fase 1b.
    if (!idsContas.has(a.principalId)) return;
    const p = papel(a.roleDefinitionId);
    const escopo = texto(a.directoryScopeId, 500) ?? "/";
    const chave = `${a.principalId}|${p.id}|${escopo}|${atribuicao}`;
    if (vistos.has(chave)) return;
    vistos.add(chave);
    papeis.push({ contaIdExterno: a.principalId, papelIdExterno: p.id, papelNome: p.nome, escopo, atribuicao, privilegiado: p.privilegiado, terminaEm });
  };
  ativas.forEach((a) => adicionarPapel(a, "ATIVA", null));
  elegiveis.forEach((e) => adicionarPapel(e, "ELEGIVEL", data(e.scheduleInfo?.expiration?.endDateTime)));

  // ── Eventos: logins e auditoria do diretório (P1 para logins) ─────────────
  const desde = opcoes.eventosDesde.toISOString().replace(/\.\d{3}Z$/, "Z");
  const eventos: EventoColetado[] = [];

  const logins = await opcional(
    avisos,
    "logs de login",
    () =>
      graph.listar<{
        id: string;
        createdDateTime?: string;
        userId?: string;
        userPrincipalName?: string;
        appDisplayName?: string;
        ipAddress?: string;
        clientAppUsed?: string;
        conditionalAccessStatus?: string;
        isInteractive?: boolean;
        location?: { city?: string; countryOrRegion?: string };
        status?: { errorCode?: number; failureReason?: string };
      }>(`/v1.0/auditLogs/signIns?$filter=createdDateTime ge ${desde}&$top=999`, "logs de login"),
    [],
  );
  for (const l of logins) {
    const quando = data(l.createdDateTime);
    if (!quando) continue;
    const codigo = l.status?.errorCode;
    eventos.push({
      idExterno: l.id.slice(0, 255),
      ocorridoEm: quando,
      classeUid: 3002,
      atividade: "Login",
      resultado: codigo === 0 ? "SUCESSO" : typeof codigo === "number" ? "FALHA" : "DESCONHECIDO",
      atorIdExterno: l.userId ?? null,
      atorLogin: texto(l.userPrincipalName, 320)?.toLowerCase() ?? null,
      alvo: null,
      ip: ipOuNulo(l.ipAddress),
      pais: texto(l.location?.countryOrRegion, 2)?.toUpperCase() ?? null,
      cidade: texto(l.location?.city, 200),
      aplicativo: texto(l.appDisplayName, 300),
      fonte: "ENTRA_LOGIN",
      detalhes: {
        codigoErro: typeof codigo === "number" ? codigo : null,
        motivoFalha: codigo ? texto(l.status?.failureReason, 300) : null,
        clienteUsado: texto(l.clientAppUsed, 100),
        acessoCondicional: texto(l.conditionalAccessStatus, 50),
        interativo: typeof l.isInteractive === "boolean" ? l.isInteractive : null,
      },
    });
  }

  const auditoria = await opcional(
    avisos,
    "auditoria do diretório",
    () =>
      graph.listar<{
        id: string;
        activityDateTime?: string;
        activityDisplayName?: string;
        category?: string;
        result?: string;
        initiatedBy?: { user?: { id?: string; userPrincipalName?: string }; app?: { displayName?: string } };
        targetResources?: { displayName?: string; userPrincipalName?: string; type?: string }[];
      }>(`/v1.0/auditLogs/directoryAudits?$filter=activityDateTime ge ${desde}&$top=999`, "auditoria do diretório"),
    [],
  );
  for (const a of auditoria) {
    const quando = data(a.activityDateTime);
    if (!quando) continue;
    const alvo = a.targetResources?.[0];
    const categoria = a.category ?? "";
    eventos.push({
      idExterno: a.id.slice(0, 255),
      ocorridoEm: quando,
      classeUid: categoria === "UserManagement" ? 3001 : categoria === "RoleManagement" || categoria === "GroupManagement" ? 3005 : 6003,
      atividade: texto(a.activityDisplayName, 200) ?? "Atividade no diretório",
      resultado: a.result === "success" ? "SUCESSO" : a.result === "failure" ? "FALHA" : "DESCONHECIDO",
      atorIdExterno: a.initiatedBy?.user?.id ?? null,
      atorLogin: texto(a.initiatedBy?.user?.userPrincipalName, 320)?.toLowerCase() ?? texto(a.initiatedBy?.app?.displayName, 320),
      // Alvo do tipo usuário: UPN em minúsculas (a busca "sobre a pessoa" compara por igualdade e índice).
      alvo: alvo?.type === "User" && alvo.userPrincipalName ? texto(alvo.userPrincipalName, 500)?.toLowerCase() ?? null : texto(alvo?.userPrincipalName ?? alvo?.displayName, 500),
      ip: null,
      pais: null,
      cidade: null,
      aplicativo: null,
      fonte: "ENTRA_AUDITORIA",
      detalhes: { categoria: texto(categoria, 100), tipoAlvo: texto(alvo?.type, 100) },
    });
  }

  return { contas, grupos, papeis, licencas, eventos, avisos };
}
