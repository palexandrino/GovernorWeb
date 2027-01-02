/**
 * Conector Microsoft (Entra ID e M365): lê o diretório e os logs pelo Graph e
 * entrega o snapshot comum. Só GET; nada é criado ou alterado no tenant.
 *
 * Partes que dependem de licença (Entra ID P1/P2) ou de permissão opcional não
 * derrubam a coleta: viram aviso no resumo e o restante segue.
 */
import { ErroGraph, ErroPermissaoGraph, type ClienteGraph } from "./graph";
import { coletarConfiguracaoMicrosoft } from "./configuracao";
import { permissoesAltasEm } from "@/lib/deteccao/permissoes";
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
  type AplicativoColetado,
  type CredencialColetada,
  type DispositivoColetado,
  type OrigemDispositivo,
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

/** Recurso afetado num registro de auditoria do diretório. */
interface AlvoAuditoria {
  id?: string;
  displayName?: string;
  userPrincipalName?: string;
  type?: string;
  modifiedProperties?: { displayName?: string; newValue?: string | null }[];
}

/** Valor novo de uma propriedade alterada (o Graph manda texto JSON, ex.: "\"Global Administrator\""). */
function propriedadeNova(alvos: readonly AlvoAuditoria[], nome: string): string | null {
  for (const t of alvos) {
    const p = t.modifiedProperties?.find((m) => m.displayName === nome);
    if (p && typeof p.newValue === "string") {
      try {
        const v: unknown = JSON.parse(p.newValue);
        if (typeof v === "string") return v;
      } catch {
        // não é JSON: usa o texto como veio
      }
      return p.newValue;
    }
  }
  return null;
}

/**
 * Detalhes da auditoria usados pelas detecções (M12): role atribuída (template, nome e se é
 * privilegiada) e permissões de um consentimento. Só metadados; nenhum segredo vem nesses campos.
 */
export function detalhesAuditoria(alvos: readonly AlvoAuditoria[], appIniciador?: string | null): Record<string, string | boolean | null> {
  const role = alvos.find((t) => t.type === "Role");
  const template = texto(propriedadeNova(alvos, "Role.TemplateId") ?? role?.id, 64)?.toLowerCase() ?? null;
  const nomeRole = texto(propriedadeNova(alvos, "Role.DisplayName") ?? role?.displayName, 200);
  // Consentimento ("Consent to application"), concessão delegada por API ("Add delegated permission
  // grant") e permissão de aplicação ("Add app role assignment to service principal").
  const bruto = propriedadeNova(alvos, "ConsentAction.Permissions") ?? propriedadeNova(alvos, "DelegatedPermissionGrant.Scope") ?? propriedadeNova(alvos, "AppRole.Value");
  const admin = propriedadeNova(alvos, "ConsentContext.IsAdminConsent");
  const saida: Record<string, string | boolean | null> = {};
  if (template || nomeRole) {
    saida.papelTemplate = template;
    saida.papelNome = nomeRole;
    saida.papelPrivilegiado = template ? MAPA_PRIVILEGIADAS.has(template) : false;
  }
  if (bruto) {
    // As permissões altas são avaliadas no texto inteiro, antes de qualquer corte para caber na coluna.
    saida.permissoesAltas = permissoesAltasEm(bruto).join(" ") || null;
    saida.permissoes = texto(bruto, 1000);
    saida.consentimentoAdmin = admin === null ? null : /^true$/i.test(admin);
  }
  // App que fez a mudança (ex.: MS-PIM, que replica no diretório as ativações de role elegível).
  const app = texto(appIniciador, 120);
  if (app && (template || nomeRole)) saida.iniciadoPorApp = app;
  return saida;
}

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
  /** Tenant monitorado: separa apps do próprio tenant dos apps de terceiros. */
  tenantId?: string;
  /** Limite de grupos cujos membros são lidos (uma chamada por grupo). */
  maxGruposComMembros?: number;
}

// ─── Aplicativos e credenciais (issue #18) ─────────────────────────────────────
// Só metadados: o Graph não devolve o valor de segredos, e o campo "key" dos
// certificados nunca é pedido nem lido.
type CredencialGraph = { keyId?: string; displayName?: string; startDateTime?: string; endDateTime?: string };
type DonoGraph = { id?: string; userPrincipalName?: string; displayName?: string };
type AplicativoGraph = {
  id: string;
  appId?: string;
  displayName?: string;
  createdDateTime?: string;
  passwordCredentials?: CredencialGraph[];
  keyCredentials?: CredencialGraph[];
  owners?: DonoGraph[];
};
type ServicePrincipalGraph = AplicativoGraph & { servicePrincipalType?: string; accountEnabled?: boolean; appOwnerOrganizationId?: string };

function credenciais(a: AplicativoGraph): CredencialColetada[] {
  const mapear = (lista: CredencialGraph[] | undefined, tipo: CredencialColetada["tipo"]) =>
    (lista ?? [])
      .filter((c) => typeof c.keyId === "string")
      .slice(0, 100)
      .map((c) => ({ idExterno: (c.keyId as string).slice(0, 255), tipo, nome: texto(c.displayName, 300), inicio: data(c.startDateTime), fim: data(c.endDateTime) }));
  return [...mapear(a.passwordCredentials, "SEGREDO"), ...mapear(a.keyCredentials, "CERTIFICADO")];
}

function donos(lista: DonoGraph[] | undefined): string[] {
  return (lista ?? [])
    .map((d) => texto(d.userPrincipalName, 320)?.toLowerCase() ?? texto(d.displayName, 300))
    .filter((d): d is string => Boolean(d))
    .slice(0, 50);
}

const CREDENCIAIS = "passwordCredentials,keyCredentials";

async function coletarAplicativos(
  graph: ClienteGraph,
  avisos: string[],
  tenantId: string | undefined,
): Promise<{ itens: AplicativoColetado[]; lidos: AplicativoColetado["tipo"][] } | undefined> {
  const registros = await opcional(
    avisos,
    "aplicativos registrados",
    () =>
      graph.listar<AplicativoGraph>(
        `/v1.0/applications?$select=id,appId,displayName,createdDateTime,${CREDENCIAIS}&$expand=owners($select=id,userPrincipalName,displayName)&$top=999`,
        "aplicativos",
      ),
    null,
  );
  const principais = await opcional(
    avisos,
    "service principals",
    () =>
      graph.listar<ServicePrincipalGraph>(
        `/v1.0/servicePrincipals?$select=id,appId,displayName,servicePrincipalType,accountEnabled,appOwnerOrganizationId,${CREDENCIAIS}&$top=999`,
        "service principals",
      ),
    null,
  );
  // null = sem permissão: aquela parte não foi lida e não pode apagar nada do que já está salvo.
  if (!registros && !principais) return undefined;

  const apps: AplicativoColetado[] = (registros ?? []).map((a) => ({
    idExterno: a.id.slice(0, 255),
    appId: texto(a.appId, 100),
    nome: texto(a.displayName, 300) ?? a.id,
    tipo: "REGISTRO",
    doProprioTenant: true,
    habilitado: null,
    donos: donos(a.owners),
    criadoNaOrigemEm: data(a.createdDateTime),
    credenciais: credenciais(a),
  }));
  // Service principals: só os que têm credencial própria (os nativos da Microsoft e as
  // identidades gerenciadas, cuja chave o Azure gira sozinho, ficam de fora).
  for (const sp of principais ?? []) {
    if (sp.servicePrincipalType === "ManagedIdentity") continue;
    const cred = credenciais(sp);
    if (cred.length === 0) continue;
    apps.push({
      idExterno: sp.id.slice(0, 255),
      appId: texto(sp.appId, 100),
      nome: texto(sp.displayName, 300) ?? sp.id,
      tipo: "SERVICE_PRINCIPAL",
      doProprioTenant: tenantId && sp.appOwnerOrganizationId ? sp.appOwnerOrganizationId.toLowerCase() === tenantId.toLowerCase() : null,
      habilitado: typeof sp.accountEnabled === "boolean" ? sp.accountEnabled : null,
      donos: [],
      criadoNaOrigemEm: null,
      credenciais: cred,
    });
  }
  const lidos: AplicativoColetado["tipo"][] = [];
  if (registros) lidos.push("REGISTRO");
  if (principais) lidos.push("SERVICE_PRINCIPAL");
  return { itens: apps, lidos };
}

// ─── Devices (issue #19) ───────────────────────────────────────────────────────
type DeviceGraph = {
  id: string;
  deviceId?: string;
  displayName?: string;
  operatingSystem?: string;
  operatingSystemVersion?: string;
  trustType?: string;
  isCompliant?: boolean | null;
  isManaged?: boolean | null;
  accountEnabled?: boolean;
  approximateLastSignInDateTime?: string;
  registeredOwners?: { id?: string }[];
};
type ManagedDeviceGraph = {
  id: string;
  deviceName?: string;
  operatingSystem?: string;
  osVersion?: string;
  complianceState?: string;
  isEncrypted?: boolean;
  lastSyncDateTime?: string;
  userId?: string;
  azureADDeviceId?: string;
};

const VINCULO = new Map([
  ["AzureAd", "Ingressado no Entra"],
  ["ServerAd", "Híbrido (AD e Entra)"],
  ["Workplace", "Registrado (pessoal)"],
]);

function conformidade(c: boolean | null | undefined): DispositivoColetado["conformidade"] {
  return c === true ? "CONFORME" : c === false ? "NAO_CONFORME" : "DESCONHECIDA";
}

async function coletarDispositivos(
  graph: ClienteGraph,
  avisos: string[],
): Promise<{ itens: DispositivoColetado[]; lidas: OrigemDispositivo[] } | undefined> {
  const entra = await opcional(
    avisos,
    "devices do Entra",
    () =>
      graph.listar<DeviceGraph>(
        "/v1.0/devices?$select=id,deviceId,displayName,operatingSystem,operatingSystemVersion,trustType,isCompliant,isManaged,accountEnabled,approximateLastSignInDateTime&$expand=registeredOwners($select=id)&$top=999",
        "devices",
      ),
    null,
  );
  // Sem o Entra não há base para o inventário: mantém o que já está salvo.
  if (!entra) return undefined;
  // Intune é opcional (licença e permissão próprias): sem ele, o inventário fica só com o Entra.
  // Tenant sem Intune costuma responder 400 ("not applicable to target tenant"): também é opcional.
  const intune = await opcional(
    avisos,
    "devices do Intune",
    () =>
      lerIntune().catch((erro: unknown) => {
        if (erro instanceof ErroGraph && (erro.status === 400 || erro.status === 404)) throw new ErroPermissaoGraph("devices do Intune", erro.status);
        throw erro;
      }),
    null,
  );
  function lerIntune() {
    return (
      graph.listar<ManagedDeviceGraph>(
        "/v1.0/deviceManagement/managedDevices?$select=id,deviceName,operatingSystem,osVersion,complianceState,isEncrypted,lastSyncDateTime,userId,azureADDeviceId&$top=999",
        "devices do Intune",
      )
    );
  }

  const porDeviceId = new Map<string, DispositivoColetado>();
  const lista: DispositivoColetado[] = entra.map((d) => {
    const disp: DispositivoColetado = {
      idExterno: d.id.slice(0, 255),
      nome: texto(d.displayName, 300),
      sistema: texto(d.operatingSystem, 100),
      versaoSistema: texto(d.operatingSystemVersion, 100),
      origem: "ENTRA",
      vinculo: (d.trustType ? VINCULO.get(d.trustType) : undefined) ?? texto(d.trustType, 60),
      conformidade: conformidade(d.isCompliant),
      gerenciado: typeof d.isManaged === "boolean" ? d.isManaged : null,
      // Criptografia só vem do Intune; sem ele lido, undefined preserva o valor já salvo.
      criptografado: undefined,
      habilitado: typeof d.accountEnabled === "boolean" ? d.accountEnabled : null,
      ultimoContatoEm: data(d.approximateLastSignInDateTime),
      contas: (d.registeredOwners ?? []).map((o) => o.id).filter((id): id is string => typeof id === "string").slice(0, 20),
    };
    if (d.deviceId) porDeviceId.set(d.deviceId.toLowerCase(), disp);
    return disp;
  });

  for (const m of intune ?? []) {
    const conforme = m.complianceState === "compliant" ? true : m.complianceState === "noncompliant" ? false : null;
    const doEntra = m.azureADDeviceId ? porDeviceId.get(m.azureADDeviceId.toLowerCase()) : undefined;
    if (doEntra) {
      // Mesmo aparelho: o Intune completa o registro do Entra (criptografia, conformidade, último contato).
      doEntra.criptografado = typeof m.isEncrypted === "boolean" ? m.isEncrypted : null;
      if (conforme !== null) doEntra.conformidade = conformidade(conforme);
      doEntra.gerenciado = true;
      doEntra.ultimoContatoEm = maisRecente(doEntra.ultimoContatoEm, data(m.lastSyncDateTime));
      if (m.userId && !doEntra.contas.includes(m.userId)) doEntra.contas.push(m.userId);
      continue;
    }
    lista.push({
      idExterno: `intune:${m.id}`.slice(0, 255),
      nome: texto(m.deviceName, 300),
      sistema: texto(m.operatingSystem, 100),
      versaoSistema: texto(m.osVersion, 100),
      origem: "INTUNE",
      vinculo: "Gerenciado pelo Intune",
      conformidade: conformidade(conforme),
      gerenciado: true,
      criptografado: typeof m.isEncrypted === "boolean" ? m.isEncrypted : null,
      habilitado: null,
      ultimoContatoEm: data(m.lastSyncDateTime),
      contas: m.userId ? [m.userId] : [],
    });
  }
  if (!intune) avisos.push("devices do Intune: criptografia e conformidade detalhada não atualizadas nesta coleta");
  return { itens: lista, lidas: intune ? ["ENTRA", "INTUNE"] : ["ENTRA"] };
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
  let elegiveisLidas = false;
  const elegiveis = await opcional(
    avisos,
    "roles elegíveis (PIM)",
    async () => {
      const r = await graph.listar<{ principalId: string; roleDefinitionId: string; directoryScopeId?: string; scheduleInfo?: { expiration?: { endDateTime?: string } } }>(
        "/v1.0/roleManagement/directory/roleEligibilitySchedules?$select=principalId,roleDefinitionId,directoryScopeId,scheduleInfo",
        "roles elegíveis",
      );
      elegiveisLidas = true;
      return r;
    },
    [],
  );
  // Quais atribuições ativas são ativação do PIM (e não concessão): o drift não trata cada
  // ativação como role nova. Mesma permissão (RoleManagement.Read.Directory); sem P2, fica sem.
  // Qualquer falha aqui só tira a informação (o drift usa a regra aproximada); não derruba a coleta.
  let ativacoes: Set<string> | null = null;
  try {
    ativacoes = new Set(
      (
        await graph.listar<{ principalId: string; roleDefinitionId: string; directoryScopeId?: string }>(
          "/v1.0/roleManagement/directory/roleAssignmentScheduleInstances?$filter=assignmentType eq 'Activated'&$select=principalId,roleDefinitionId,directoryScopeId",
          "ativações do PIM",
        )
      ).map((a) => `${a.principalId}|${papel(a.roleDefinitionId).id}|${texto(a.directoryScopeId, 500) ?? "/"}`),
    );
  } catch (erro) {
    if (!(erro instanceof ErroPermissaoGraph) && !(erro instanceof ErroGraph)) throw erro;
    avisos.push("ativações do PIM: indisponíveis no tenant (sem Entra ID P2 ou sem permissão)");
  }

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
    papeis.push({
      contaIdExterno: a.principalId,
      papelIdExterno: p.id,
      papelNome: p.nome,
      escopo,
      atribuicao,
      privilegiado: p.privilegiado,
      terminaEm,
      ...(atribuicao === "ATIVA" && ativacoes ? { ativacaoPim: ativacoes.has(`${a.principalId}|${p.id}|${escopo}`) } : {}),
    });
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
        targetResources?: AlvoAuditoria[];
      }>(`/v1.0/auditLogs/directoryAudits?$filter=activityDateTime ge ${desde}&$top=999`, "auditoria do diretório"),
    [],
  );
  for (const a of auditoria) {
    const quando = data(a.activityDateTime);
    if (!quando) continue;
    // Alvo principal: a conta (quando houver) e não a role ou o grupo envolvidos.
    const alvo = a.targetResources?.find((t) => t.type === "User") ?? a.targetResources?.[0];
    const categoria = a.category ?? "";
    const extra = detalhesAuditoria(a.targetResources ?? [], a.initiatedBy?.app?.displayName);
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
      detalhes: { categoria: texto(categoria, 100), tipoAlvo: texto(alvo?.type, 100), ...extra },
    });
  }

  const aplicativos = await coletarAplicativos(graph, avisos, opcoes.tenantId);
  const dispositivos = await coletarDispositivos(graph, avisos);
  // M7: configuração de segurança do tenant (SCuBA). Cada parte sem permissão vira aviso.
  const configuracao = await coletarConfiguracaoMicrosoft(graph, avisos);

  return {
    contas,
    grupos,
    papeis,
    licencas,
    eventos,
    aplicativos: aplicativos?.itens,
    tiposAplicativoLidos: aplicativos?.lidos,
    ...(elegiveisLidas ? {} : { atribuicoesNaoLidas: ["ELEGIVEL" as const] }),
    dispositivos: dispositivos?.itens,
    origensDispositivoLidas: dispositivos?.lidas,
    configuracao,
    avisos,
  };
}
