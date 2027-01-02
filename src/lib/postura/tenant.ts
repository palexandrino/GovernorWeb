/**
 * Postura de configuração do tenant (M7, v0.4.0-alpha.1): regras puras sobre o retrato da
 * configuração (Microsoft Entra ID e Google Workspace), baseadas nos baselines CISA SCuBA.
 *
 * Cada regra declara de que parte do retrato depende. Parte nula (não lida: falta de permissão ou
 * licença) = a regra não é avaliada e entra em `naoAvaliadas`; o recálculo mantém abertas as
 * constatações dela (perder a permissão não pode "resolver" um problema).
 *
 * IDs SCuBA citados só onde conferidos no baseline publicado; nos demais, a seção do baseline.
 */
import type { ConfiguracaoGoogle, ConfiguracaoMicrosoft, ConfiguracaoTenant, PoliticaAcessoCondicional, PoliticaGoogle } from "@/lib/coleta/tipos";
import type { ConstatacaoCalculada, Severidade } from "./regras";

/** Força de autenticação interna "resistente a phishing" do Entra (ID fixo em todo tenant). */
export const FORCA_RESISTENTE_PHISHING = "00000000-0000-0000-0000-000000000004";
export const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";
/** Papéis de convidado do Entra: acesso de membro (o que o SCuBA desaconselha), limitado e restrito. */
export const PAPEL_CONVIDADO_MEMBRO = "a0b1b346-4d3e-4e8b-98f8-753987be4970";
/** Validade de senha "nunca expira" no Graph. */
export const SENHA_NUNCA_EXPIRA = 2_147_483_647;

export const REGRAS_TENANT: Readonly<Record<string, { titulo: string; referencia: string; recomendacao: string; fonte: "MICROSOFT" | "GOOGLE" }>> = {
  M365_LEGADO_NAO_BLOQUEADO: {
    fonte: "MICROSOFT",
    titulo: "Autenticação legada não bloqueada",
    referencia: "CISA SCuBA MS.AAD.1.1",
    recomendacao: "Criar política de acesso condicional para todos os usuários e apps que bloqueie os clientes Exchange ActiveSync e outros clientes legados.",
  },
  M365_MFA_NAO_EXIGIDO: {
    fonte: "MICROSOFT",
    titulo: "MFA não exigido para todos os usuários",
    referencia: "CISA SCuBA MS.AAD.3.2",
    recomendacao: "Exigir MFA para todos os usuários e apps (acesso condicional) ou, sem Entra ID P1, ligar os padrões de segurança.",
  },
  M365_MFA_RESISTENTE_NAO_EXIGIDO: {
    fonte: "MICROSOFT",
    titulo: "MFA resistente a phishing não exigido para todos",
    referencia: "CISA SCuBA MS.AAD.3.1",
    recomendacao: "Exigir a força de autenticação \"MFA resistente a phishing\" (FIDO2, passkey, Windows Hello, certificado) para todos os usuários.",
  },
  M365_ADMIN_SEM_FORCA_RESISTENTE: {
    fonte: "MICROSOFT",
    titulo: "Global Administrator sem exigência de MFA resistente a phishing",
    referencia: "CISA SCuBA MS.AAD.3.6",
    recomendacao: "Política de acesso condicional ativa para as roles altamente privilegiadas exigindo a força \"MFA resistente a phishing\".",
  },
  M365_METODOS_FRACOS: {
    fonte: "MICROSOFT",
    titulo: "Métodos fracos habilitados (SMS, ligação ou e-mail)",
    referencia: "CISA SCuBA MS.AAD.3.5v2",
    recomendacao: "Desabilitar SMS, ligação e código por e-mail na política de métodos de autenticação, depois de migrar os usuários para métodos fortes.",
  },
  M365_MIGRACAO_METODOS: {
    fonte: "MICROSOFT",
    titulo: "Migração da política de métodos de autenticação incompleta",
    referencia: "CISA SCuBA MS.AAD.3.4",
    recomendacao: "Concluir a migração (Migration Complete) para que só a política de métodos de autenticação valha.",
  },
  M365_CODIGO_DISPOSITIVO: {
    fonte: "MICROSOFT",
    titulo: "Fluxo de código de dispositivo não bloqueado",
    referencia: "CISA SCuBA MS.AAD.3.9",
    recomendacao: "Política de acesso condicional bloqueando o fluxo de autenticação por código de dispositivo (usado em phishing de tokens).",
  },
  M365_RISCO_NAO_BLOQUEADO: {
    fonte: "MICROSOFT",
    titulo: "Usuários e logins de alto risco não bloqueados",
    referencia: "CISA SCuBA MS.AAD.2 (exige Entra ID P2)",
    recomendacao: "Bloquear usuários de alto risco e logins de alto risco por acesso condicional (Identity Protection).",
  },
  M365_USUARIOS_REGISTRAM_APPS: {
    fonte: "MICROSOFT",
    titulo: "Usuários comuns podem registrar aplicativos",
    referencia: "CISA SCuBA MS.AAD.5.1",
    recomendacao: "Desligar \"Users can register applications\" (allowedToCreateApps) e deixar o registro com administradores.",
  },
  M365_USUARIOS_CONSENTEM: {
    fonte: "MICROSOFT",
    titulo: "Usuários comuns podem consentir aplicativos",
    referencia: "CISA SCuBA MS.AAD.5.2",
    recomendacao: "Remover o consentimento de usuários (ManagePermissionGrantsForSelf) e deixar o consentimento com administradores.",
  },
  M365_SEM_FLUXO_CONSENTIMENTO: {
    fonte: "MICROSOFT",
    titulo: "Fluxo de consentimento do administrador desligado",
    referencia: "CISA SCuBA MS.AAD.5.3",
    recomendacao: "Ligar o fluxo de pedido de consentimento ao administrador, para que usuários peçam em vez de consentir.",
  },
  M365_DONOS_GRUPO_CONSENTEM: {
    fonte: "MICROSOFT",
    titulo: "Donos de grupo podem consentir aplicativos",
    referencia: "CISA SCuBA MS.AAD.5.4",
    recomendacao: "Remover o consentimento de donos para recursos próprios (ManagePermissionGrantsForOwnedResource).",
  },
  M365_SENHA_EXPIRA: {
    fonte: "MICROSOFT",
    titulo: "Senhas com expiração periódica",
    referencia: "CISA SCuBA MS.AAD.6.1; NIST SP 800-63B",
    recomendacao: "Definir as senhas do domínio para nunca expirar (troca só com indício de comprometimento), com MFA forte.",
  },
  M365_CONVIDADO_ACESSO_MEMBRO: {
    fonte: "MICROSOFT",
    titulo: "Convidados com o mesmo acesso de membros ao diretório",
    referencia: "CISA SCuBA MS.AAD.8.1",
    recomendacao: "Definir o acesso de convidados como limitado ou restrito.",
  },
  M365_TODOS_CONVIDAM: {
    fonte: "MICROSOFT",
    titulo: "Qualquer pessoa pode convidar externos",
    referencia: "CISA SCuBA MS.AAD.8.2",
    recomendacao: "Restringir convites a administradores e à role Guest Inviter.",
  },
  GWS_2SV_NAO_IMPOSTA: {
    fonte: "GOOGLE",
    titulo: "Verificação em duas etapas não imposta",
    referencia: "CISA SCuBA GWS.COMMONCONTROLS.1.1",
    recomendacao: "Impor a verificação em duas etapas para todas as unidades organizacionais.",
  },
  GWS_2SV_SEM_CHAVE: {
    fonte: "GOOGLE",
    titulo: "Verificação em duas etapas aceita métodos sem resistência a phishing",
    referencia: "CISA SCuBA GWS.COMMONCONTROLS.1.1",
    recomendacao: "Permitir só chave de segurança ou passkey (\"Only security key\") nos métodos da verificação em duas etapas.",
  },
  GWS_CONFIAR_DISPOSITIVO: {
    fonte: "GOOGLE",
    titulo: "Usuários podem marcar o dispositivo como confiável e pular a 2SV",
    referencia: "CISA SCuBA GWS.COMMONCONTROLS.1.5",
    recomendacao: "Desligar \"Allow user to trust the device\".",
  },
  GWS_SESSAO_LONGA: {
    fonte: "GOOGLE",
    titulo: "Sessão web acima de 12 horas",
    referencia: "CISA SCuBA GWS Common Controls: duração da sessão",
    recomendacao: "Limitar a duração da sessão web a no máximo 12 horas.",
  },
  GWS_SENHA_FRACA: {
    fonte: "GOOGLE",
    titulo: "Política de senha fraca",
    referencia: "CISA SCuBA GWS Common Controls: senhas seguras; NIST SP 800-63B",
    recomendacao: "Exigir senha forte com no mínimo 12 caracteres (16 recomendado), aplicada no próximo login, sem reuso e sem expiração periódica.",
  },
  GWS_RECUPERACAO_SUPER_ADMIN: {
    fonte: "GOOGLE",
    titulo: "Super administradores podem recuperar a conta sozinhos",
    referencia: "CISA SCuBA GWS Common Controls: recuperação de conta",
    recomendacao: "Desligar a recuperação de conta por autoatendimento para super administradores.",
  },
  GWS_APPS_MENOS_SEGUROS: {
    fonte: "GOOGLE",
    titulo: "Acesso de apps menos seguros permitido",
    referencia: "Google: apps menos seguros (autenticação só com senha)",
    recomendacao: "Bloquear o acesso de apps menos seguros.",
  },
  GWS_APPS_NAO_CONFIGURADOS: {
    fonte: "GOOGLE",
    titulo: "Apps de terceiros não configurados com acesso aos dados",
    referencia: "CISA SCuBA GWS Common Controls: acesso de apps às APIs do Google",
    recomendacao: "Definir os apps de terceiros não configurados como bloqueados (ou só login) e liberar apenas os apps avaliados.",
  },
};

export interface ResultadoTenant {
  constatacoes: ConstatacaoCalculada[];
  /** Regras não avaliadas por falta de dado (por conector): as constatações abertas delas ficam. */
  naoAvaliadas: { conectorId: string; regra: string }[];
}

type Retrato = { conectorId: string; dados: ConfiguracaoTenant };

const ativa = (p: PoliticaAcessoCondicional) => p.estado === "enabled";
const paraTodos = (p: PoliticaAcessoCondicional) => ativa(p) && p.todosUsuarios && p.todosApps;

function nova(conectorId: string, regra: string, severidade: Severidade, detalhes: ConstatacaoCalculada["detalhes"] = {}, sufixo = ""): ConstatacaoCalculada {
  // eslint-disable-next-line security/detect-object-injection -- regra é constante deste módulo
  const r = REGRAS_TENANT[regra]!;
  return { regra, chave: sufixo ? `${conectorId}|${sufixo}` : conectorId, severidade, titulo: r.titulo, pessoaId: null, contaId: null, conectorId, detalhes: { referencia: r.referencia, ...detalhes } };
}

function avaliarMicrosoft(conectorId: string, c: ConfiguracaoMicrosoft, saida: ResultadoTenant) {
  const faltou = (regras: string[]) => saida.naoAvaliadas.push(...regras.map((regra) => ({ conectorId, regra })));
  const ac = c.acessoCondicional;
  const padroes = c.padroesSeguranca === true;

  // MFA básico e bloqueio de legado: padrões de segurança ligados cumprem. Fora isso, só dá para concluir
  // lendo o acesso condicional — sem ele, a regra fica não avaliada (o MFA pode estar na política não lida).
  if (!padroes && ac === null) {
    faltou(["M365_LEGADO_NAO_BLOQUEADO", "M365_MFA_NAO_EXIGIDO"]);
  } else if (!padroes && ac !== null) {
    if (!ac.some((p) => paraTodos(p) && p.clientesLegados && p.bloqueia)) saida.constatacoes.push(nova(conectorId, "M365_LEGADO_NAO_BLOQUEADO", "ALTA", { padroesSeguranca: c.padroesSeguranca }));
    const mfaTodos = ac.some((p) => paraTodos(p) && (p.exigeMfa || p.forcaAutenticacao !== null));
    if (!mfaTodos) saida.constatacoes.push(nova(conectorId, "M365_MFA_NAO_EXIGIDO", "CRITICA", { padroesSeguranca: c.padroesSeguranca, politicasAtivas: ac.filter(ativa).length }));
  }
  if (ac === null) {
    faltou(["M365_MFA_RESISTENTE_NAO_EXIGIDO", "M365_ADMIN_SEM_FORCA_RESISTENTE", "M365_CODIGO_DISPOSITIVO", "M365_RISCO_NAO_BLOQUEADO"]);
  } else {
    const resistenteTodos = ac.some((p) => paraTodos(p) && p.forcaAutenticacao === FORCA_RESISTENTE_PHISHING);
    if (!resistenteTodos) {
      // Políticas só em modo relatório contam como "em preparação", mas não cumprem.
      const emRelatorio = ac.filter((p) => p.estado === "enabledForReportingButNotEnforced" && p.forcaAutenticacao === FORCA_RESISTENTE_PHISHING).map((p) => p.nome);
      saida.constatacoes.push(nova(conectorId, "M365_MFA_RESISTENTE_NAO_EXIGIDO", "ALTA", { soEmModoRelatorio: emRelatorio.join(", ").slice(0, 300) || null }));
    }
    const resistenteAdmin = resistenteTodos || ac.some((p) => ativa(p) && p.todosApps && p.rolesIncluidas.includes(GLOBAL_ADMIN) && p.forcaAutenticacao === FORCA_RESISTENTE_PHISHING);
    if (!resistenteAdmin) saida.constatacoes.push(nova(conectorId, "M365_ADMIN_SEM_FORCA_RESISTENTE", "CRITICA"));
    if (!ac.some((p) => ativa(p) && p.todosUsuarios && p.fluxoCodigoDispositivo && p.bloqueia)) saida.constatacoes.push(nova(conectorId, "M365_CODIGO_DISPOSITIVO", "MEDIA"));
    const riscoUsuario = ac.some((p) => ativa(p) && p.todosUsuarios && p.riscoUsuario.includes("high") && p.bloqueia);
    const riscoLogin = ac.some((p) => ativa(p) && p.todosUsuarios && p.riscoLogin.includes("high") && p.bloqueia);
    if (!riscoUsuario || !riscoLogin) saida.constatacoes.push(nova(conectorId, "M365_RISCO_NAO_BLOQUEADO", "MEDIA", { usuarioAltoRiscoBloqueado: riscoUsuario, loginAltoRiscoBloqueado: riscoLogin }));
  }

  if (c.metodos === null) {
    faltou(["M365_METODOS_FRACOS", "M365_MIGRACAO_METODOS"]);
  } else {
    const fracos = c.metodos.filter((m) => m.habilitado && ["sms", "voice", "email"].includes(m.id.toLowerCase())).map((m) => m.id);
    if (fracos.length) saida.constatacoes.push(nova(conectorId, "M365_METODOS_FRACOS", "ALTA", { metodos: fracos.join(", ") }));
    if (c.migracaoMetodos !== null && c.migracaoMetodos !== "migrationComplete") saida.constatacoes.push(nova(conectorId, "M365_MIGRACAO_METODOS", "BAIXA", { estado: c.migracaoMetodos }));
  }

  if (c.autorizacao === null) {
    faltou(["M365_USUARIOS_REGISTRAM_APPS", "M365_USUARIOS_CONSENTEM", "M365_DONOS_GRUPO_CONSENTEM", "M365_CONVIDADO_ACESSO_MEMBRO", "M365_TODOS_CONVIDAM"]);
  } else {
    const a = c.autorizacao;
    if (a.usuariosCriamApps === true) saida.constatacoes.push(nova(conectorId, "M365_USUARIOS_REGISTRAM_APPS", "MEDIA"));
    const proprios = a.politicasConsentimento.filter((x) => x.startsWith("ManagePermissionGrantsForSelf."));
    if (proprios.length) saida.constatacoes.push(nova(conectorId, "M365_USUARIOS_CONSENTEM", "ALTA", { politicas: proprios.join(", ").slice(0, 300) }));
    const donos = a.politicasConsentimento.filter((x) => x.startsWith("ManagePermissionGrantsForOwnedResource."));
    if (donos.length) saida.constatacoes.push(nova(conectorId, "M365_DONOS_GRUPO_CONSENTEM", "MEDIA", { politicas: donos.join(", ").slice(0, 300) }));
    if (a.papelConvidado === PAPEL_CONVIDADO_MEMBRO) saida.constatacoes.push(nova(conectorId, "M365_CONVIDADO_ACESSO_MEMBRO", "MEDIA"));
    if (a.convitesDe === "everyone" || a.convitesDe === "adminsGuestInvitersAndAllMembers") saida.constatacoes.push(nova(conectorId, "M365_TODOS_CONVIDAM", "BAIXA", { convitesDe: a.convitesDe }));
  }

  if (c.fluxoConsentimentoAdmin === null) faltou(["M365_SEM_FLUXO_CONSENTIMENTO"]);
  else if (!c.fluxoConsentimentoAdmin) saida.constatacoes.push(nova(conectorId, "M365_SEM_FLUXO_CONSENTIMENTO", "MEDIA"));

  if (c.dominios === null) {
    faltou(["M365_SENHA_EXPIRA"]);
  } else {
    // Domínios federados seguem a política do IdP externo; não verificados não recebem usuários.
    const expirando = c.dominios.filter((d) => d.verificado && !d.federado && d.validadeSenhaDias !== null && d.validadeSenhaDias < SENHA_NUNCA_EXPIRA);
    if (expirando.length) saida.constatacoes.push(nova(conectorId, "M365_SENHA_EXPIRA", "BAIXA", { dominios: expirando.map((d) => `${d.nome} (${d.validadeSenhaDias} dias)`).join(", ").slice(0, 300) }));
  }
}

/** "3600s" ou 3600 → segundos; inválido → null. */
function segundos(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const t = v.trim();
    if (!t.endsWith("s")) return null;
    const n = Number(t.slice(0, -1));
    return t.length > 1 && Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

const alvo = (p: PoliticaGoogle) => p.unidade ?? p.grupo ?? "raiz";

function avaliarGoogle(conectorId: string, c: ConfiguracaoGoogle, agora: Date, saida: ResultadoTenant) {
  if (c.politicas === null) {
    saida.naoAvaliadas.push(...Object.entries(REGRAS_TENANT).filter(([, r]) => r.fonte === "GOOGLE").map(([regra]) => ({ conectorId, regra })));
    return;
  }
  // Para o mesmo tipo e alvo, a política do administrador prevalece sobre a padrão do sistema.
  const comAdmin = new Set(c.politicas.filter((p) => !p.sistema).map((p) => `${p.tipo}|${alvo(p)}`));
  const vigentes = c.politicas.filter((p) => !p.sistema || !comAdmin.has(`${p.tipo}|${alvo(p)}`));
  const doTipo = (t: string) => vigentes.filter((p) => p.tipo === t);

  // 2SV imposta: cada política de imposição (raiz, OU ou grupo) precisa de enforcedFrom já no passado —
  // uma OU filha pode sobrescrever a raiz. Sem nenhuma política, o padrão é não impor.
  const imposicoes = doTipo("security.two_step_verification_enforcement");
  const imposta = (p: PoliticaGoogle) => {
    if (typeof p.valor.enforcedFrom !== "string") return false;
    const d = new Date(p.valor.enforcedFrom);
    return !Number.isNaN(d.getTime()) && d.getTime() <= agora.getTime();
  };
  if (imposicoes.length === 0) saida.constatacoes.push(nova(conectorId, "GWS_2SV_NAO_IMPOSTA", "CRITICA", { politicasDeImposicao: 0 }));
  for (const p of imposicoes.filter((x) => !imposta(x))) {
    saida.constatacoes.push(nova(conectorId, "GWS_2SV_NAO_IMPOSTA", "CRITICA", { alvo: alvo(p), impostaAPartirDe: typeof p.valor.enforcedFrom === "string" ? p.valor.enforcedFrom.slice(0, 30) : null }, `imposicao|${alvo(p)}`));
  }

  // Métodos: sem política, o padrão aceita todos (inclusive SMS e ligação).
  const fatores = doTipo("security.two_step_verification_enforcement_factor");
  if (fatores.length === 0) saida.constatacoes.push(nova(conectorId, "GWS_2SV_SEM_CHAVE", "ALTA", { metodosPermitidos: "ALL (padrão)" }));
  for (const p of fatores) {
    const conjunto = String(p.valor.allowedSignInFactorSet ?? "ALL");
    if (conjunto === "PASSKEY_ONLY") continue;
    saida.constatacoes.push(nova(conectorId, "GWS_2SV_SEM_CHAVE", conjunto === "ALL" ? "ALTA" : "MEDIA", { metodosPermitidos: conjunto, alvo: alvo(p) }, `fator|${alvo(p)}`));
  }

  for (const p of doTipo("security.two_step_verification_device_trust")) {
    if (p.valor.allowTrustingDevice === true) saida.constatacoes.push(nova(conectorId, "GWS_CONFIAR_DISPOSITIVO", "MEDIA", { alvo: alvo(p) }, alvo(p)));
  }
  for (const p of doTipo("security.session_controls")) {
    const s = segundos(p.valor.webSessionDuration);
    if (s !== null && s > 12 * 3600) saida.constatacoes.push(nova(conectorId, "GWS_SESSAO_LONGA", "MEDIA", { horas: Math.round(s / 3600), alvo: alvo(p) }, alvo(p)));
  }
  for (const p of doTipo("security.password")) {
    const problemas: string[] = [];
    const minimo = typeof p.valor.minimumLength === "number" ? p.valor.minimumLength : null;
    if (minimo !== null && minimo < 12) problemas.push(`mínimo de ${minimo} caracteres`);
    if (p.valor.allowedStrength === "WEAK") problemas.push("senha fraca permitida");
    if (p.valor.enforceRequirementsAtLogin === false) problemas.push("regras não aplicadas no login");
    if (p.valor.allowReuse === true) problemas.push("reuso permitido");
    const expira = segundos(p.valor.expirationDuration);
    if (expira !== null && expira > 0) problemas.push(`expira a cada ${Math.round(expira / 86400)} dias`);
    if (problemas.length) saida.constatacoes.push(nova(conectorId, "GWS_SENHA_FRACA", problemas.length > 1 || (minimo !== null && minimo < 8) ? "MEDIA" : "BAIXA", { problemas: problemas.join("; "), alvo: alvo(p) }, alvo(p)));
  }
  for (const p of doTipo("security.super_admin_account_recovery")) {
    if (p.valor.enableAccountRecovery === true) saida.constatacoes.push(nova(conectorId, "GWS_RECUPERACAO_SUPER_ADMIN", "ALTA", { alvo: alvo(p) }, alvo(p)));
  }
  for (const p of doTipo("security.less_secure_apps")) {
    if (p.valor.allowLessSecureApps === true) saida.constatacoes.push(nova(conectorId, "GWS_APPS_MENOS_SEGUROS", "ALTA", { alvo: alvo(p) }, alvo(p)));
  }
  // Apps de terceiros não configurados: sem política (ou sem nível), o padrão dá acesso aos dados.
  const apps = doTipo("api_controls.unconfigured_third_party_apps");
  const nivel = (p: PoliticaGoogle) => String(p.valor.accessLevel ?? "");
  if (apps.length === 0 || apps.some((p) => !["BLOCK_ALL", "ALLOW_SIGN_IN_ONLY"].includes(nivel(p)))) {
    saida.constatacoes.push(nova(conectorId, "GWS_APPS_NAO_CONFIGURADOS", "MEDIA", { nivel: apps.map(nivel).filter(Boolean).join(", ") || "padrão" }));
  }
}

export function avaliarTenants(retratos: Retrato[], agora = new Date()): ResultadoTenant {
  const saida: ResultadoTenant = { constatacoes: [], naoAvaliadas: [] };
  for (const r of retratos) {
    if (r.dados.fonte === "MICROSOFT") avaliarMicrosoft(r.conectorId, r.dados, saida);
    else if (r.dados.fonte === "GOOGLE") avaliarGoogle(r.conectorId, r.dados, agora, saida);
  }
  return saida;
}
