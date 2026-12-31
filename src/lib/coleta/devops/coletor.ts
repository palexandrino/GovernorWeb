/**
 * Coletor do Azure DevOps (issue #20): usuários com nível de acesso e último acesso,
 * grupos de segurança do próprio DevOps com membros diretos, e quem é administrador
 * da coleção ou de projeto. Só leitura, pelo mesmo app multi-tenant (sem PAT pessoal).
 *
 * Unificação: conta com origem "aad" segue a pessoa da conta do Entra com o mesmo objectId
 * (originId); sem ele, cai para o e-mail. Conta "msa" (Microsoft pessoal) não é unificada.
 * Assim a regra de conta órfã aponta quem segue ativo no DevOps depois de desativado no Entra.
 *
 * Grupos do Entra dentro dos grupos de administração (#43): o coletor registra o objectId de
 * cada um no grupo de admin; a etapa `derivarPapeisViaGruposEntra` usa os membros já coletados
 * pelo conector Microsoft para dar o papel privilegiado a quem é admin por esse caminho.
 *
 * Log de auditoria (auditservice, só GET) entra na timeline em OCSF. É opcional: sem a permissão
 * "View audit log" ou com a auditoria desligada na organização, vira aviso e a coleta segue.
 */
import { ipOuNulo, texto as textoLimpo, type ClasseOcsf, type ContaColetada, type EventoColetado, type GrupoColetado, type PapelColetado, type Snapshot, type TipoConta } from "../tipos";
import { ErroGraph, ErroPermissaoGraph } from "../microsoft/graph";
import type { ClienteDevOps } from "./cliente";

type GraphUserDevOps = {
  descriptor?: string;
  displayName?: string;
  principalName?: string;
  mailAddress?: string;
  origin?: string;
  originId?: string;
  metaType?: string;
  subjectKind?: string;
  directoryAlias?: string;
};
type EntitlementDevOps = {
  id?: string;
  user?: GraphUserDevOps;
  accessLevel?: { licenseDisplayName?: string; accountLicenseType?: string; status?: string };
  lastAccessedDate?: string;
  dateCreated?: string;
};
type GrupoDevOps = { descriptor?: string; displayName?: string; principalName?: string; origin?: string; originId?: string; description?: string };
type EntradaAuditoria = {
  id?: string;
  timestamp?: string;
  actorUPN?: string;
  actorDisplayName?: string;
  ipAddress?: string;
  actionId?: string;
  details?: string;
  area?: string;
  category?: string;
  scopeDisplayName?: string;
  projectName?: string;
  authenticationMechanism?: string;
};

/** Áreas do log do DevOps que tratam de quem acessa o quê viram "gestão de acesso" (OCSF 3005). */
const AREAS_DE_ACESSO = new Set(["group", "security", "permissions", "token", "licensing"]);
// Acima disso, guarda os primeiros e avisa (truncar aqui não apaga nada já salvo).
const MAX_GRUPOS_ENTRA_POR_ADMIN = 500;
/** objectId do Entra: GUID na prática; aceita só o alfabeto seguro, sem caminho nem espaço. */
const OBJECT_ID = /^[A-Za-z0-9-]{1,64}$/;
type MembroDevOps = { memberDescriptor?: string; containerDescriptor?: string };

const API_ENTITLEMENTS = "/_apis/userentitlements?api-version=7.1";
const API_GRUPOS = "/_apis/graph/groups?api-version=7.1-preview.1";
const MAX_GRUPOS = 1000;

/** Grupos que dão administração de projeto. O da coleção é conferido pelo prefixo da organização. */
const GRUPO_ADMIN_PROJETO = /\\Project Administrators$/i;
const ehAdminDaColecao = (nome: string, organizacao: string) => nome.toLowerCase() === `[${organizacao.toLowerCase()}]\\project collection administrators`;

const texto = (v: unknown, max = 320): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** O DevOps usa 0001-01-01 para "nunca acessou". */
function dataValida(v: unknown): Date | null {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) || d.getUTCFullYear() < 2000 ? null : d;
}

function tipoConta(u: GraphUserDevOps): TipoConta {
  if (u.subjectKind && u.subjectKind.toLowerCase() !== "user") return "APLICACAO";
  return u.metaType?.toLowerCase() === "guest" ? "CONVIDADO" : "USUARIO";
}

export interface OpcoesColetaDevOps {
  /** Início da janela do log de auditoria. Sem ele (teste de acesso), a auditoria não é lida. */
  eventosDesde?: Date;
}

export async function coletarDevOps(cliente: ClienteDevOps, organizacao: string, opcoes: OpcoesColetaDevOps = {}): Promise<Snapshot> {
  const avisos: string[] = [];

  // Usuários com licença: base obrigatória (sem ela a coleta falha, como nas outras fontes).
  const entitlements = await cliente.listar<EntitlementDevOps>("vsaex", API_ENTITLEMENTS, "usuários do Azure DevOps", "items");
  const contas: ContaColetada[] = [];
  for (const e of entitlements) {
    const u = e.user ?? {};
    const id = texto(u.descriptor, 512);
    if (!id) continue;
    const login = texto(u.principalName)?.toLowerCase() ?? null;
    const status = e.accessLevel?.status?.toLowerCase() ?? null;
    contas.push({
      idExterno: id,
      login,
      email: texto(u.mailAddress)?.toLowerCase() ?? (login?.includes("@") ? login : null),
      nomeExibicao: texto(u.displayName, 256),
      tipo: tipoConta(u),
      // "active" é o único estado em que a pessoa entra; pending/disabled/expired/deleted não.
      habilitada: status ? status === "active" : null,
      ultimoLoginEm: dataValida(e.lastAccessedDate),
      criadaNaOrigemEm: dataValida(e.dateCreated),
      matricula: null,
      departamento: null,
      cargo: null,
      // O DevOps herda o MFA do Entra ID: não há informação própria aqui.
      mfaRegistrado: null,
      mfaResistentePhishing: null,
      mfaMetodos: [],
      dados: {
        nivelAcesso: texto(e.accessLevel?.licenseDisplayName, 100),
        statusLicenca: status,
        origem: texto(u.origin, 20),
        idNaOrigem: texto(u.originId, 64),
      },
    });
  }
  const porDescritor = new Set(contas.map((c) => c.idExterno));
  // Lista vazia numa organização que existe é quase sempre falta de privilégio: gravar marcaria
  // todas as contas como removidas. Melhor falhar a coleta e manter o que já está salvo.
  if (contas.length === 0) throw new ErroGraph("usuários do Azure DevOps (lista vazia: confira o acesso do service principal)", 0);

  // Grupos de segurança do próprio DevOps (os grupos do Entra já vêm pelo conector Microsoft).
  // Obrigatórios, como os usuários: se virassem lista vazia por falta de permissão, a
  // persistência apagaria grupos e administradores já salvos. Falha aqui aborta a coleta.
  const grupos: GrupoColetado[] = [];
  const papeis: PapelColetado[] = [];
  const todosGrupos = await cliente.listar<GrupoDevOps>("vssps", API_GRUPOS, "grupos do Azure DevOps");
  // Descritor vai no caminho da URL: só o alfabeto que o DevOps usa, nunca "." ou "..".
  const descritorSeguro = (d: unknown): d is string => typeof d === "string" && d.length <= 512 && /^[A-Za-z0-9._-]+$/.test(d) && d !== "." && d !== "..";
  const nativos = todosGrupos.filter((g) => g.origin?.toLowerCase() === "vsts" && descritorSeguro(g.descriptor));
  // Grupos do Entra que o DevOps conhece: descritor → objectId e nome (para expandir os admins).
  const gruposEntra = new Map(
    todosGrupos
      .filter((g) => g.origin?.toLowerCase() === "aad" && typeof g.descriptor === "string" && typeof g.originId === "string" && OBJECT_ID.test(g.originId))
      .map((g) => [g.descriptor as string, { objectId: (g.originId as string).toLowerCase(), nome: texto(g.displayName, 256) ?? (g.originId as string) }]),
  );
  // Truncar apagaria os grupos e admins que ficassem de fora (a persistência substitui por conector).
  if (nativos.length > MAX_GRUPOS) throw new ErroGraph(`grupos do Azure DevOps (${nativos.length} grupos, acima do limite de ${MAX_GRUPOS})`, 0);

  for (const g of nativos) {
    const descritor = g.descriptor as string;
    let membros: MembroDevOps[];
    try {
      membros = await cliente.listar<MembroDevOps>(
        "vssps",
        `/_apis/graph/Memberships/${encodeURIComponent(descritor)}?direction=down&api-version=7.1-preview.1`,
        "membros de grupo do Azure DevOps",
      );
    } catch (e) {
      // Grupo apagado entre a listagem e a leitura dos membros: sai do snapshot, como na origem.
      if (e instanceof ErroGraph && e.status === 404) continue;
      throw e;
    }
    // Só membros diretos que são contas do snapshot (grupos aninhados não são expandidos).
    const diretos = [...new Set(membros.map((m) => m.memberDescriptor).filter((d): d is string => typeof d === "string" && porDescritor.has(d)))];
    const nome = texto(g.principalName, 256) ?? texto(g.displayName, 256) ?? descritor;
    const adminColecao = ehAdminDaColecao(nome, organizacao);
    const ehAdmin = adminColecao || GRUPO_ADMIN_PROJETO.test(nome);
    const escopo = nome.replace(/^\[([^\]]+)\].*$/, "$1");
    const papel = {
      papelIdExterno: adminColecao ? "devops:project-collection-administrators" : `devops:project-administrators:${escopo.toLowerCase()}`,
      papelNome: adminColecao ? "Project Collection Administrators" : "Project Administrators",
      escopo: adminColecao ? "Organização do Azure DevOps" : `Projeto ${escopo}`,
    };

    // Grupos do Entra aninhados no grupo de admin: guardados para a derivação (um nível).
    const entraAninhados = ehAdmin
      ? [...new Map(membros.map((m) => (m.memberDescriptor ? gruposEntra.get(m.memberDescriptor) : undefined)).filter((x) => x !== undefined).map((x) => [x.objectId, x])).values()]
      : [];
    if (entraAninhados.length > MAX_GRUPOS_ENTRA_POR_ADMIN) {
      avisos.push(`${papel.papelNome} (${escopo}): ${entraAninhados.length} grupos do Entra aninhados; só os ${MAX_GRUPOS_ENTRA_POR_ADMIN} primeiros entram no cálculo de admins`);
      entraAninhados.length = MAX_GRUPOS_ENTRA_POR_ADMIN;
    }
    grupos.push({
      idExterno: descritor,
      nome,
      email: null,
      tipo: "SEGURANCA",
      membros: diretos,
      dados: ehAdmin ? { papelAdmin: papel, gruposEntra: entraAninhados } : undefined,
    });

    if (ehAdmin) {
      for (const contaIdExterno of diretos) papeis.push({ contaIdExterno, ...papel, atribuicao: "ATIVA", privilegiado: true, terminaEm: null });
    }
  }

  const eventos = opcoes.eventosDesde ? await coletarAuditoria(cliente, opcoes.eventosDesde, avisos) : [];
  return { contas, grupos, papeis, licencas: [], eventos, avisos };
}

/** Log de auditoria da organização (opcional). Só metadados: sem o conteúdo de `data`. */
async function coletarAuditoria(cliente: ClienteDevOps, desde: Date, avisos: string[]): Promise<EventoColetado[]> {
  let entradas: EntradaAuditoria[];
  try {
    entradas = await cliente.listar<EntradaAuditoria>(
      "auditservice",
      `/_apis/audit/auditlog?startTime=${encodeURIComponent(desde.toISOString())}&batchSize=200&api-version=7.1-preview.1`,
      "auditoria do Azure DevOps",
      "decoratedAuditLogEntries",
    );
  } catch (e) {
    // A auditoria é opcional: nenhuma falha dela pode derrubar o inventário (usuários, grupos, admins).
    // 403: sem "View audit log". 404: auditoria desligada na organização (política do Entra).
    if (e instanceof ErroPermissaoGraph || (e instanceof ErroGraph && e.status === 404)) {
      avisos.push("auditoria do Azure DevOps não lida: conceda 'View audit log' ao app e confira se a auditoria está ligada na organização");
    } else {
      avisos.push(`auditoria do Azure DevOps não lida nesta coleta (${e instanceof ErroGraph ? e.message : "falha na leitura"}); usuários, grupos e admins foram atualizados`);
    }
    return [];
  }
  const eventos: EventoColetado[] = [];
  for (const a of entradas) {
    const id = textoLimpo(a.id, 255);
    const quando = dataValida(a.timestamp);
    if (!id || !quando) continue;
    const area = (a.area ?? "").toLowerCase();
    const classe: ClasseOcsf = AREAS_DE_ACESSO.has(area) ? 3005 : 6003;
    eventos.push({
      idExterno: id,
      ocorridoEm: quando,
      classeUid: classe,
      atividade: textoLimpo(a.details, 200) ?? textoLimpo(a.actionId, 200) ?? "Atividade no Azure DevOps",
      // O log do DevOps registra ações concluídas.
      resultado: "SUCESSO",
      atorIdExterno: null,
      // Só o UPN liga o evento a uma conta. O nome de exibição é escolhido por quem cria o app ou o
      // usuário e poderia imitar o login de outra pessoa: fica nos detalhes, nunca no login.
      atorLogin: textoLimpo(a.actorUPN, 320)?.toLowerCase() ?? null,
      alvo: null,
      ip: ipOuNulo(a.ipAddress),
      pais: null,
      cidade: null,
      aplicativo: "Azure DevOps",
      fonte: "DEVOPS_AUDITORIA",
      detalhes: {
        area: textoLimpo(a.area, 100),
        acao: textoLimpo(a.actionId, 200),
        categoria: textoLimpo(a.category, 50),
        escopo: textoLimpo(a.scopeDisplayName, 200),
        projeto: textoLimpo(a.projectName, 200),
        ator: textoLimpo(a.actorDisplayName, 200),
        // Só o tipo (ex.: PAT, OAuth); o resto do campo traz ids de autorização.
        autenticacao: textoLimpo(a.authenticationMechanism?.split(/[\s:]/)[0], 50),
      },
    });
  }
  return eventos;
}
