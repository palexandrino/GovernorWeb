/**
 * Coletor do Azure DevOps (issue #20): usuários com nível de acesso e último acesso,
 * grupos de segurança do próprio DevOps com membros diretos, e quem é administrador
 * da coleção ou de projeto. Só leitura, pelo mesmo app multi-tenant (sem PAT pessoal).
 *
 * Unificação: as contas vêm com login (principalName) e e-mail, e a unificação liga à
 * mesma pessoa do Entra ID. Assim a regra de conta órfã aponta quem segue ativo no
 * DevOps depois de desativado no Entra.
 */
import type { ContaColetada, GrupoColetado, PapelColetado, Snapshot, TipoConta } from "../tipos";
import { ErroGraph } from "../microsoft/graph";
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
type GrupoDevOps = { descriptor?: string; displayName?: string; principalName?: string; origin?: string; description?: string };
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

export async function coletarDevOps(cliente: ClienteDevOps, organizacao: string): Promise<Snapshot> {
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
    grupos.push({ idExterno: descritor, nome, email: null, tipo: "SEGURANCA", membros: diretos });

    const adminColecao = ehAdminDaColecao(nome, organizacao);
    if (adminColecao || GRUPO_ADMIN_PROJETO.test(nome)) {
      const escopo = nome.replace(/^\[([^\]]+)\].*$/, "$1");
      for (const contaIdExterno of diretos) {
        papeis.push({
          contaIdExterno,
          papelIdExterno: adminColecao ? "devops:project-collection-administrators" : `devops:project-administrators:${escopo.toLowerCase()}`,
          papelNome: adminColecao ? "Project Collection Administrators" : "Project Administrators",
          escopo: adminColecao ? "Organização do Azure DevOps" : `Projeto ${escopo}`,
          atribuicao: "ATIVA",
          privilegiado: true,
          terminaEm: null,
        });
      }
    }
  }

  return { contas, grupos, papeis, licencas: [], eventos: [], avisos };
}
