/**
 * Conector Google Workspace: diretório (usuários, grupos, roles de admin) e
 * relatórios de atividade (login e console de administração). Só GET.
 */
import { coletarConfiguracaoGoogle } from "./configuracao";
import {
  data,
  emailOuNulo,
  ipOuNulo,
  texto,
  type ContaColetada,
  type EventoColetado,
  type GrupoColetado,
  type PapelColetado,
  type Snapshot,
  type ValorSimples,
  type DispositivoColetado,
  type ConfiguracaoGoogle,
} from "../tipos";

export class ErroPermissaoGoogle extends Error {
  constructor(public readonly recurso: string, public readonly status: number) {
    super(`sem permissão para ${recurso} (HTTP ${status})`);
    this.name = "ErroPermissaoGoogle";
  }
}

export class ErroGoogle extends Error {
  constructor(public readonly recurso: string, public readonly status: number) {
    super(`falha ao ler ${recurso} (HTTP ${status})`);
    this.name = "ErroGoogle";
  }
}

const BASE = "https://admin.googleapis.com";

export interface OpcoesClienteGoogle {
  token: () => Promise<string>;
  fetchImpl: typeof fetch;
  /** Host da API (padrão: Admin SDK). A Policy API usa https://cloudidentity.googleapis.com. */
  base?: string;
  maxPaginas?: number;
  esperar?: (ms: number) => Promise<void>;
}

export function criarClienteGoogle(opcoes: OpcoesClienteGoogle) {
  const esperar = opcoes.esperar ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxPaginas = opcoes.maxPaginas ?? 200;
  const base = opcoes.base ?? BASE;

  async function obter(url: string, recurso: string): Promise<Record<string, unknown>> {
    for (let tentativa = 1; ; tentativa++) {
      const r = await opcoes.fetchImpl(url, { method: "GET", headers: { authorization: `Bearer ${await opcoes.token()}`, accept: "application/json" } });
      if (r.ok) return (await r.json()) as Record<string, unknown>;
      if ((r.status === 429 || r.status === 503) && tentativa < 4) {
        await esperar(Math.min(2 ** tentativa * 1000, 30_000));
        continue;
      }
      if (r.status === 401 || r.status === 403) throw new ErroPermissaoGoogle(recurso, r.status);
      throw new ErroGoogle(recurso, r.status);
    }
  }

  /** Lê todas as páginas (pageToken). `chave` é o campo da lista na resposta (users, groups...). */
  async function listar<T>(caminho: string, chave: string, recurso: string): Promise<T[]> {
    const itens: T[] = [];
    let token: string | undefined;
    for (let pagina = 0; ; pagina++) {
      if (pagina >= maxPaginas) throw new ErroGoogle(`${recurso} (limite de ${maxPaginas} páginas)`, 0);
      const separador = caminho.includes("?") ? "&" : "?";
      const url = `${base}${caminho}${token ? `${separador}pageToken=${encodeURIComponent(token)}` : ""}`;
      const json = await obter(url, recurso);
      // eslint-disable-next-line security/detect-object-injection -- `chave` é constante do chamador
      const lista = json[chave];
      if (Array.isArray(lista)) itens.push(...(lista as T[]));
      token = typeof json.nextPageToken === "string" && json.nextPageToken !== "" ? json.nextPageToken : undefined;
      if (!token) return itens;
    }
  }

  /** Uma leitura só (sem paginar): usada no teste de acesso do conector. */
  const obterUm = (caminho: string, recurso: string) => obter(`${base}${caminho}`, recurso);
  return { listar, obterUm };
}

export type ClienteGoogle = ReturnType<typeof criarClienteGoogle>;

type UsuarioGoogle = {
  id: string;
  primaryEmail?: string;
  name?: { fullName?: string };
  suspended?: boolean;
  archived?: boolean;
  isAdmin?: boolean;
  isDelegatedAdmin?: boolean;
  isEnrolledIn2Sv?: boolean;
  isEnforcedIn2Sv?: boolean;
  lastLoginTime?: string;
  creationTime?: string;
  orgUnitPath?: string;
  externalIds?: { type?: string; value?: string }[];
  organizations?: { department?: string; title?: string; primary?: boolean }[];
};

type EventoAtividade = {
  id?: { time?: string; uniqueQualifier?: string; applicationName?: string };
  actor?: { email?: string; profileId?: string };
  ipAddress?: string;
  events?: { name?: string; type?: string; parameters?: { name?: string; value?: string; boolValue?: boolean }[] }[];
};

async function opcional<T>(avisos: string[], parte: string, fn: () => Promise<T>, padrao: T): Promise<T> {
  try {
    return await fn();
  } catch (erro) {
    if (erro instanceof ErroPermissaoGoogle) {
      avisos.push(`${parte}: sem permissão no domínio`);
      return padrao;
    }
    throw erro;
  }
}

// ─── Devices (issue #19) ───────────────────────────────────────────────────────
type MovelGoogle = {
  resourceId?: string;
  model?: string;
  os?: string;
  type?: string;
  status?: string;
  lastSync?: string;
  email?: string[];
  encryptionStatus?: string;
};
type ChromeGoogle = { deviceId?: string; model?: string; osVersion?: string; status?: string; lastSync?: string; annotatedUser?: string; recentUsers?: { email?: string }[] };

const emails = (lista: (string | undefined)[]) =>
  [...new Set(lista.map((e) => emailOuNulo(e)).filter((e): e is string => Boolean(e)))].slice(0, 20);

async function coletarDispositivosGoogle(cliente: ClienteGoogle): Promise<DispositivoColetado[]> {
  const moveis = await cliente.listar<MovelGoogle>(
    // fields: só o que o GovernorWeb usa (sem IMEI, serial, MAC, apps instalados — minimização LGPD).
    "/admin/directory/v1/customer/my_customer/devices/mobile?projection=FULL&maxResults=100&fields=nextPageToken,mobiledevices(resourceId,model,os,type,status,lastSync,email,encryptionStatus)",
    "mobiledevices",
    "devices móveis",
  );
  const chromes = await cliente.listar<ChromeGoogle>(
    "/admin/directory/v1/customer/my_customer/devices/chromeos?projection=BASIC&maxResults=200&fields=nextPageToken,chromeosdevices(deviceId,model,osVersion,status,lastSync,annotatedUser)",
    "chromeosdevices",
    "devices ChromeOS",
  );
  const lista: DispositivoColetado[] = [];
  for (const d of moveis) {
    if (!d.resourceId) continue;
    lista.push({
      idExterno: `movel:${d.resourceId}`.slice(0, 255),
      nome: texto(d.model, 300),
      sistema: texto(d.os, 100) ?? texto(d.type, 100),
      versaoSistema: null,
      origem: "GOOGLE_MOVEL",
      vinculo: texto(d.type, 60),
      conformidade: "DESCONHECIDA",
      gerenciado: true,
      criptografado: d.encryptionStatus ? d.encryptionStatus.toLowerCase() === "encrypted" : null,
      habilitado: d.status ? d.status === "APPROVED" : null,
      ultimoContatoEm: data(d.lastSync),
      contas: emails(d.email ?? []),
    });
  }
  for (const d of chromes) {
    if (!d.deviceId) continue;
    lista.push({
      idExterno: `chromeos:${d.deviceId}`.slice(0, 255),
      nome: texto(d.model, 300),
      sistema: "ChromeOS",
      versaoSistema: texto(d.osVersion, 100),
      origem: "GOOGLE_CHROMEOS",
      vinculo: "Gerenciado pelo Google",
      conformidade: "DESCONHECIDA",
      gerenciado: true,
      criptografado: null,
      habilitado: d.status ? d.status === "ACTIVE" : null,
      ultimoContatoEm: data(d.lastSync),
      contas: emails([d.annotatedUser, ...(d.recentUsers ?? []).map((u) => u.email)]),
    });
  }
  return lista;
}

export async function coletarGoogle(
  cliente: ClienteGoogle,
  opcoes: {
    eventosDesde: Date;
    maxGruposComMembros?: number;
    /** Cliente com o token dos escopos de devices (pedido à parte; falha vira aviso). */
    clienteDispositivos?: () => ClienteGoogle;
    /** Cliente da Policy API com o token do escopo de políticas (M7; falha vira aviso). */
    clientePoliticas?: () => ClienteGoogle;
  },
): Promise<Snapshot> {
  const avisos: string[] = [];

  const usuarios = await cliente.listar<UsuarioGoogle>(
    "/admin/directory/v1/users?customer=my_customer&maxResults=500&projection=full",
    "users",
    "usuários",
  );
  const contas: ContaColetada[] = usuarios.map((u) => {
    const org = u.organizations?.find((o) => o.primary) ?? u.organizations?.[0];
    const matricula = u.externalIds?.find((e) => e.type === "organization")?.value;
    return {
      idExterno: u.id,
      login: emailOuNulo(u.primaryEmail),
      email: emailOuNulo(u.primaryEmail),
      nomeExibicao: texto(u.name?.fullName, 300),
      tipo: "USUARIO",
      habilitada: u.suspended === true || u.archived === true ? false : true,
      ultimoLoginEm: data(u.lastLoginTime),
      criadaNaOrigemEm: data(u.creationTime),
      matricula: texto(matricula, 100),
      departamento: texto(org?.department, 200),
      cargo: texto(org?.title, 200),
      mfaRegistrado: typeof u.isEnrolledIn2Sv === "boolean" ? u.isEnrolledIn2Sv : null,
      // A Directory API não informa o tipo de segundo fator: fica desconhecido.
      mfaResistentePhishing: null,
      mfaMetodos: u.isEnrolledIn2Sv ? ["2sv"] : [],
      dados: {
        unidadeOrganizacional: texto(u.orgUnitPath, 300),
        "2svObrigatorio": u.isEnforcedIn2Sv === true,
        arquivada: u.archived === true,
      },
    };
  });
  const idsContas = new Set(contas.map((c) => c.idExterno));

  // ── Grupos e membros ──────────────────────────────────────────────────────
  const gruposGoogle = await opcional(
    avisos,
    "grupos",
    () => cliente.listar<{ id: string; name?: string; email?: string }>("/admin/directory/v1/groups?customer=my_customer&maxResults=200", "groups", "grupos"),
    [],
  );
  const limite = opcoes.maxGruposComMembros ?? 500;
  if (gruposGoogle.length > limite) avisos.push(`membros lidos só nos primeiros ${limite} grupos`);
  const grupos: GrupoColetado[] = [];
  for (const [i, g] of gruposGoogle.entries()) {
    const membros =
      i < limite
        ? (await cliente.listar<{ id?: string; type?: string }>(`/admin/directory/v1/groups/${encodeURIComponent(g.id)}/members?maxResults=200`, "members", "membros de grupo"))
            .filter((m) => m.type === "USER" && typeof m.id === "string" && idsContas.has(m.id))
            .map((m) => m.id as string)
        : [];
    grupos.push({ idExterno: g.id, nome: texto(g.name, 300) ?? g.id, email: emailOuNulo(g.email), tipo: "GOOGLE", membros });
  }

  // ── Roles de administrador ────────────────────────────────────────────────
  // Sem roles ou sem atribuições, as roles ativas desta coleta são parciais (só Super Admin, pelo
  // campo isAdmin): a persistência mantém as anteriores e o drift não compara (atribuicoesNaoLidas).
  let rolesLidas = false;
  let atribuicoesLidas = false;
  const roles = await opcional(
    avisos,
    "roles de administrador",
    async () => {
      const r = await cliente.listar<{ roleId?: string; roleName?: string; isSuperAdminRole?: boolean }>("/admin/directory/v1/customer/my_customer/roles?maxResults=100", "items", "roles");
      rolesLidas = true;
      return r;
    },
    [],
  );
  const role = new Map(roles.filter((r) => r.roleId).map((r) => [String(r.roleId), r]));
  const atribuicoes = await opcional(
    avisos,
    "atribuições de roles",
    async () => {
      const r = await cliente.listar<{ roleId?: string; assignedTo?: string; scopeType?: string; orgUnitId?: string }>(
        "/admin/directory/v1/customer/my_customer/roleassignments?maxResults=200",
        "items",
        "atribuições de roles",
      );
      atribuicoesLidas = true;
      return r;
    },
    [],
  );
  const papeis: PapelColetado[] = [];
  for (const a of atribuicoes) {
    if (!a.assignedTo || !idsContas.has(a.assignedTo) || !a.roleId) continue;
    const r = role.get(String(a.roleId));
    papeis.push({
      contaIdExterno: a.assignedTo,
      papelIdExterno: String(a.roleId).slice(0, 255),
      papelNome: texto(r?.roleName, 300) ?? String(a.roleId),
      escopo: a.scopeType === "ORG_UNIT" ? `ou:${texto(a.orgUnitId, 400) ?? "?"}` : "/",
      atribuicao: "ATIVA",
      // Super Admin e roles de sistema que administram usuários ou segurança.
      privilegiado: r?.isSuperAdminRole === true || /(_SEED_ADMIN_ROLE|USER_MANAGEMENT|SECURITY|GROUPS_ADMIN)/i.test(r?.roleName ?? ""),
      terminaEm: null,
    });
  }
  // Super admins aparecem também pelo campo isAdmin, mesmo sem ler as atribuições.
  for (const u of usuarios) {
    if (u.isAdmin && !papeis.some((p) => p.contaIdExterno === u.id && p.privilegiado)) {
      papeis.push({ contaIdExterno: u.id, papelIdExterno: "super-admin", papelNome: "Super Admin", escopo: "/", atribuicao: "ATIVA", privilegiado: true, terminaEm: null });
    }
  }

  // ── Eventos: login e console de administração ─────────────────────────────
  const inicio = encodeURIComponent(opcoes.eventosDesde.toISOString());
  const eventos: EventoColetado[] = [];
  const parametros = (e: NonNullable<EventoAtividade["events"]>[number]): Record<string, ValorSimples> => {
    const saida = new Map<string, ValorSimples>();
    for (const p of (e.parameters ?? []).slice(0, 10)) {
      const nome = texto(p.name, 60);
      if (nome) saida.set(nome, typeof p.boolValue === "boolean" ? p.boolValue : texto(p.value, 200));
    }
    return Object.fromEntries(saida);
  };
  const converter = async (aplicacao: "login" | "admin") => {
    const atividades = await opcional(
      avisos,
      aplicacao === "login" ? "atividade de login" : "atividade do console de admin",
      () => cliente.listar<EventoAtividade>(`/admin/reports/v1/activity/users/all/applications/${aplicacao}?startTime=${inicio}&maxResults=1000`, "items", `atividade ${aplicacao}`),
      [],
    );
    for (const at of atividades) {
      const quando = data(at.id?.time);
      if (!quando) continue;
      (at.events ?? []).slice(0, 5).forEach((e, n) => {
        const nome = texto(e.name, 200) ?? "evento";
        const falhou = /failure|suspicious/i.test(nome);
        const params = parametros(e);
        eventos.push({
          idExterno: `${texto(at.id?.uniqueQualifier, 200) ?? quando.getTime()}:${n}`,
          ocorridoEm: quando,
          classeUid: aplicacao === "login" ? 3002 : /ROLE|PRIVILEGE/i.test(nome) ? 3005 : /USER/i.test(nome) ? 3001 : 6003,
          atividade: nome,
          resultado: aplicacao === "login" ? (falhou ? "FALHA" : nome === "login_success" ? "SUCESSO" : "DESCONHECIDO") : "SUCESSO",
          atorIdExterno: texto(at.actor?.profileId, 255),
          atorLogin: emailOuNulo(at.actor?.email),
          // Console de admin: a conta afetada vem no parâmetro USER_EMAIL (ex.: ASSIGN_ROLE).
          alvo: aplicacao === "admin" ? emailOuNulo(params.USER_EMAIL) : null,
          ip: ipOuNulo(at.ipAddress),
          pais: null,
          cidade: null,
          aplicativo: aplicacao === "login" ? "Google Workspace" : "Console de administração",
          fonte: aplicacao === "login" ? "GOOGLE_LOGIN" : "GOOGLE_ADMIN",
          detalhes: params,
        });
      });
    }
  };
  await converter("login");
  await converter("admin");

  // Licenças do Workspace exigem a Enterprise License Manager API (fora do escopo da Fase 1a).
  // undefined = inventário não lido nesta coleta (a persistência não mexe nos devices já salvos);
  // [] seria "não há devices" e apagaria o inventário.
  let dispositivos: DispositivoColetado[] | undefined;
  if (opcoes.clienteDispositivos) {
    try {
      dispositivos = await coletarDispositivosGoogle(opcoes.clienteDispositivos());
    } catch (erro) {
      // Token recusado (escopo não autorizado na delegação) ou 403: só o inventário fica de fora.
      if (erro instanceof ErroPermissaoGoogle || (erro instanceof Error && erro.name === "ErroToken")) {
        avisos.push("devices do Google: escopos de devices não autorizados na delegação");
      } else {
        throw erro;
      }
    }
  }

  // M7: configuração de segurança do Workspace pela Policy API (token e escopo próprios).
  let configuracao: ConfiguracaoGoogle | undefined;
  if (opcoes.clientePoliticas) {
    try {
      configuracao = await coletarConfiguracaoGoogle(opcoes.clientePoliticas());
    } catch (erro) {
      if (erro instanceof ErroPermissaoGoogle || (erro instanceof Error && erro.name === "ErroToken")) {
        avisos.push("configuração do Workspace: escopo da Policy API não autorizado na delegação (ou o administrador delegado não é super administrador)");
      } else if (erro instanceof ErroGoogle && (erro.status === 400 || erro.status === 404)) {
        avisos.push("configuração do Workspace: Policy API indisponível no domínio");
      } else {
        throw erro;
      }
      // Sem leitura nesta coleta: o retrato vira "não lido" (regras não avaliadas, constatações abertas
      // preservadas) em vez de continuar valendo o da coleta anterior como se fosse atual.
      configuracao = { fonte: "GOOGLE", politicas: null };
    }
  }

  return {
    contas,
    grupos,
    papeis,
    licencas: [],
    eventos,
    dispositivos,
    configuracao,
    origensDispositivoLidas: dispositivos ? ["GOOGLE_MOVEL", "GOOGLE_CHROMEOS"] : undefined,
    ...(rolesLidas && atribuicoesLidas ? {} : { atribuicoesNaoLidas: ["ATIVA" as const] }),
    avisos,
  };
}
