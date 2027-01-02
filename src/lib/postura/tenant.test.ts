import { describe, expect, it } from "vitest";
import type { ConfiguracaoGoogle, ConfiguracaoMicrosoft, PoliticaAcessoCondicional, PoliticaGoogle } from "@/lib/coleta/tipos";
import { avaliarTenants, FORCA_RESISTENTE_PHISHING, GLOBAL_ADMIN, PAPEL_CONVIDADO_MEMBRO, REGRAS_TENANT, SENHA_NUNCA_EXPIRA } from "./tenant";

// Tudo fictício: nenhum tenant real.
const AGORA = new Date("2027-01-02T12:00:00Z");

const politica = (extra: Partial<PoliticaAcessoCondicional>): PoliticaAcessoCondicional => ({
  id: "p", nome: "Política demo", estado: "enabled", todosUsuarios: true, rolesIncluidas: [], exclusoes: 1, todosApps: true, clientesLegados: false,
  bloqueia: false, exigeMfa: false, forcaAutenticacao: null, fluxoCodigoDispositivo: false, riscoUsuario: [], riscoLogin: [], ...extra,
});

/** Tenant "exemplar": deve sair sem nenhuma constatação. */
const exemplar = (): ConfiguracaoMicrosoft => ({
  fonte: "MICROSOFT",
  padroesSeguranca: false,
  acessoCondicional: [
    politica({ id: "1", nome: "Resistente a phishing para todos", forcaAutenticacao: FORCA_RESISTENTE_PHISHING }),
    politica({ id: "2", nome: "Bloquear legado", clientesLegados: true, bloqueia: true }),
    politica({ id: "3", nome: "Bloquear código de dispositivo", fluxoCodigoDispositivo: true, bloqueia: true }),
    politica({ id: "4", nome: "Bloquear risco alto", riscoUsuario: ["high"], riscoLogin: ["high"], bloqueia: true }),
  ],
  autorizacao: { usuariosCriamApps: false, politicasConsentimento: [], convitesDe: "adminsAndGuestInviters", papelConvidado: "10dae51f-b6af-4016-8d66-8c2a99b929b3" },
  fluxoConsentimentoAdmin: true,
  metodos: [{ id: "Fido2", habilitado: true }, { id: "Sms", habilitado: false }],
  migracaoMetodos: "migrationComplete",
  dominios: [{ nome: "empresa-demo.com.br", verificado: true, federado: false, validadeSenhaDias: SENHA_NUNCA_EXPIRA }],
});

const ms = (c: ConfiguracaoMicrosoft) => avaliarTenants([{ conectorId: "ms", dados: c }], AGORA);
const regras = (r: ReturnType<typeof ms>) => r.constatacoes.map((k) => `${k.regra}:${k.severidade}`).sort();

describe("postura de configuração do Microsoft 365 (SCuBA)", () => {
  it("tenant exemplar não gera constatação nem regra pendente", () => {
    const r = ms(exemplar());
    expect(r.constatacoes).toEqual([]);
    expect(r.naoAvaliadas).toEqual([]);
  });

  it("toda regra tem referência SCuBA e recomendação", () => {
    for (const [id, r] of Object.entries(REGRAS_TENANT)) {
      expect(r.referencia, id).toMatch(/^(CISA SCuBA (MS\.AAD|GWS)|Google:)/);
      expect(r.recomendacao.length, id).toBeGreaterThan(20);
    }
  });

  it("tenant sem nada: todas as regras de configuração disparam", () => {
    const r = ms({
      fonte: "MICROSOFT", padroesSeguranca: false, acessoCondicional: [],
      autorizacao: { usuariosCriamApps: true, politicasConsentimento: ["ManagePermissionGrantsForSelf.microsoft-user-default-legacy", "ManagePermissionGrantsForOwnedResource.microsoft-dynamically-managed-permissions-for-team"], convitesDe: "everyone", papelConvidado: PAPEL_CONVIDADO_MEMBRO },
      fluxoConsentimentoAdmin: false, metodos: [{ id: "Sms", habilitado: true }, { id: "Voice", habilitado: true }], migracaoMetodos: "preMigration",
      dominios: [{ nome: "empresa-demo.com.br", verificado: true, federado: false, validadeSenhaDias: 90 }],
    });
    expect(new Set(r.constatacoes.map((k) => k.regra))).toEqual(new Set(Object.entries(REGRAS_TENANT).filter(([, x]) => x.fonte === "MICROSOFT").map(([k]) => k)));
    expect(regras(r)).toContain("M365_MFA_NAO_EXIGIDO:CRITICA");
    expect(r.constatacoes.every((k) => k.conectorId === "ms" && k.pessoaId === null && k.contaId === null)).toBe(true);
  });

  it("padrões de segurança cobrem MFA básico e legado, mas não a força resistente", () => {
    const r = ms({ ...exemplar(), padroesSeguranca: true, acessoCondicional: [] });
    const lista = regras(r);
    expect(lista).not.toContain("M365_MFA_NAO_EXIGIDO:CRITICA");
    expect(lista).not.toContain("M365_LEGADO_NAO_BLOQUEADO:ALTA");
    expect(lista).toContain("M365_MFA_RESISTENTE_NAO_EXIGIDO:ALTA");
  });

  it("política em modo relatório, desativada ou com exclusão de apps não cumpre", () => {
    for (const p of [politica({ estado: "enabledForReportingButNotEnforced", forcaAutenticacao: FORCA_RESISTENTE_PHISHING }), politica({ estado: "disabled", exigeMfa: true }), politica({ todosApps: false, exigeMfa: true })]) {
      const r = ms({ ...exemplar(), acessoCondicional: [p] });
      expect(regras(r)).toContain("M365_MFA_NAO_EXIGIDO:CRITICA");
    }
    const relatorio = ms({ ...exemplar(), acessoCondicional: [politica({ nome: "Piloto FIDO", estado: "enabledForReportingButNotEnforced", forcaAutenticacao: FORCA_RESISTENTE_PHISHING })] });
    expect(relatorio.constatacoes.find((k) => k.regra === "M365_MFA_RESISTENTE_NAO_EXIGIDO")?.detalhes).toMatchObject({ soEmModoRelatorio: "Piloto FIDO" });
  });

  it("força resistente só para Global Admin resolve a regra de admin, não a geral", () => {
    const c = exemplar();
    c.acessoCondicional = [politica({ todosUsuarios: false, rolesIncluidas: [GLOBAL_ADMIN], forcaAutenticacao: FORCA_RESISTENTE_PHISHING }), politica({ exigeMfa: true }), ...c.acessoCondicional!.slice(1)];
    const lista = regras(ms(c));
    expect(lista).toEqual(["M365_MFA_RESISTENTE_NAO_EXIGIDO:ALTA"]);
  });

  it("risco: só um dos dois bloqueados ainda aponta, com detalhe", () => {
    const c = exemplar();
    c.acessoCondicional = c.acessoCondicional!.map((p) => (p.id === "4" ? { ...p, riscoLogin: ["medium"] } : p));
    const k = ms(c).constatacoes.find((x) => x.regra === "M365_RISCO_NAO_BLOQUEADO");
    expect(k?.detalhes).toMatchObject({ usuarioAltoRiscoBloqueado: true, loginAltoRiscoBloqueado: false });
  });

  it("senha expirando: ignora domínio federado e não verificado", () => {
    const c = { ...exemplar(), dominios: [{ nome: "fed.demo", verificado: true, federado: true, validadeSenhaDias: 90 }, { nome: "novo.demo", verificado: false, federado: false, validadeSenhaDias: 90 }] };
    expect(regras(ms(c))).toEqual([]);
  });

  it("parte não lida (permissão faltando) vira regra não avaliada, nunca conformidade", () => {
    const r = ms({ ...exemplar(), acessoCondicional: null, metodos: null, autorizacao: null, fluxoConsentimentoAdmin: null, dominios: null });
    expect(r.constatacoes).toEqual([]);
    expect(r.naoAvaliadas.map((x) => x.regra).sort()).toEqual([
      "M365_ADMIN_SEM_FORCA_RESISTENTE", "M365_CODIGO_DISPOSITIVO", "M365_CONVIDADO_ACESSO_MEMBRO", "M365_DONOS_GRUPO_CONSENTEM", "M365_LEGADO_NAO_BLOQUEADO", "M365_METODOS_FRACOS",
      "M365_MFA_NAO_EXIGIDO", "M365_MFA_RESISTENTE_NAO_EXIGIDO", "M365_MIGRACAO_METODOS", "M365_RISCO_NAO_BLOQUEADO", "M365_SEM_FLUXO_CONSENTIMENTO", "M365_SENHA_EXPIRA",
      "M365_TODOS_CONVIDAM", "M365_USUARIOS_CONSENTEM", "M365_USUARIOS_REGISTRAM_APPS",
    ]);
    // Padrões de segurança ligados cumprem MFA básico e legado mesmo sem ler o acesso condicional.
    const comPadroes = ms({ ...exemplar(), acessoCondicional: null, padroesSeguranca: true });
    expect(comPadroes.constatacoes).toEqual([]);
    expect(comPadroes.naoAvaliadas.some((x) => x.regra === "M365_MFA_NAO_EXIGIDO")).toBe(false);
  });
});

const pg = (tipo: string, valor: PoliticaGoogle["valor"], unidade: string | null = "orgUnits/raiz"): PoliticaGoogle => ({ tipo, unidade, grupo: null, sistema: false, valor });

const gwsExemplar = (): ConfiguracaoGoogle => ({
  fonte: "GOOGLE",
  politicas: [
    pg("security.two_step_verification_enforcement", { enforcedFrom: "2026-01-01T00:00:00Z" }),
    pg("security.two_step_verification_enforcement_factor", { allowedSignInFactorSet: "PASSKEY_ONLY" }),
    pg("security.two_step_verification_device_trust", { allowTrustingDevice: false }),
    pg("security.session_controls", { webSessionDuration: "43200s" }),
    pg("security.password", { minimumLength: 14, allowedStrength: "STRONG", enforceRequirementsAtLogin: true, allowReuse: false, expirationDuration: "0s" }),
    pg("security.super_admin_account_recovery", { enableAccountRecovery: false }),
    pg("security.less_secure_apps", { allowLessSecureApps: false }),
    pg("api_controls.unconfigured_third_party_apps", { accessLevel: "ALLOW_SIGN_IN_ONLY" }),
  ],
});
const gws = (c: ConfiguracaoGoogle) => avaliarTenants([{ conectorId: "gg", dados: c }], AGORA);
const chaves = (r: ReturnType<typeof gws>) => r.constatacoes.map((k) => `${k.regra}|${k.chave}|${k.severidade}`).sort();

describe("postura de configuração do Google Workspace (SCuBA)", () => {
  it("Workspace exemplar não gera constatação", () => {
    expect(gws(gwsExemplar()).constatacoes).toEqual([]);
  });

  it("sem política nenhuma: vale o padrão do Google (2SV não imposta, todos os métodos, apps liberados)", () => {
    expect(chaves(gws({ fonte: "GOOGLE", politicas: [] }))).toEqual(["GWS_2SV_NAO_IMPOSTA|gg|CRITICA", "GWS_2SV_SEM_CHAVE|gg|ALTA", "GWS_APPS_NAO_CONFIGURADOS|gg|MEDIA"]);
  });

  it("2SV com data futura ou OU filha que sobrescreve a raiz: não imposta naquela unidade", () => {
    const c = gwsExemplar();
    c.politicas!.push(pg("security.two_step_verification_enforcement", { enforcedFrom: "2027-06-01T00:00:00Z" }, "orgUnits/vendas"));
    c.politicas!.push(pg("security.two_step_verification_enforcement", {}, "orgUnits/terceiros"));
    expect(chaves(gws(c))).toEqual(["GWS_2SV_NAO_IMPOSTA|gg|imposicao|orgUnits/terceiros|CRITICA", "GWS_2SV_NAO_IMPOSTA|gg|imposicao|orgUnits/vendas|CRITICA"]);
  });

  it("uma constatação por unidade, com severidade proporcional", () => {
    const c = gwsExemplar();
    c.politicas!.push(
      pg("security.two_step_verification_enforcement_factor", { allowedSignInFactorSet: "NO_TELEPHONY" }, "orgUnits/ti"),
      pg("security.two_step_verification_device_trust", { allowTrustingDevice: true }, "orgUnits/ti"),
      pg("security.session_controls", { webSessionDuration: "1209600s" }, "orgUnits/ti"),
      pg("security.password", { minimumLength: 6, allowReuse: true }, "orgUnits/ti"),
      pg("security.super_admin_account_recovery", { enableAccountRecovery: true }, "orgUnits/ti"),
      pg("security.less_secure_apps", { allowLessSecureApps: true }, "orgUnits/ti"),
    );
    expect(chaves(gws(c))).toEqual([
      "GWS_2SV_SEM_CHAVE|gg|fator|orgUnits/ti|MEDIA", "GWS_APPS_MENOS_SEGUROS|gg|orgUnits/ti|ALTA", "GWS_CONFIAR_DISPOSITIVO|gg|orgUnits/ti|MEDIA",
      "GWS_RECUPERACAO_SUPER_ADMIN|gg|orgUnits/ti|ALTA", "GWS_SENHA_FRACA|gg|orgUnits/ti|MEDIA", "GWS_SESSAO_LONGA|gg|orgUnits/ti|MEDIA",
    ]);
    expect(gws(c).constatacoes.find((k) => k.regra === "GWS_SESSAO_LONGA")?.detalhes).toMatchObject({ horas: 336 });
  });

  it("política padrão do sistema cede lugar à do administrador no mesmo alvo", () => {
    const c = gwsExemplar();
    c.politicas!.push({ ...pg("security.less_secure_apps", { allowLessSecureApps: true }), sistema: true });
    expect(gws(c).constatacoes).toEqual([]);
    // Sem a do administrador, a do sistema vale.
    c.politicas = c.politicas!.filter((p) => p.tipo !== "security.less_secure_apps" || p.sistema);
    expect(chaves(gws(c))).toEqual(["GWS_APPS_MENOS_SEGUROS|gg|orgUnits/raiz|ALTA"]);
  });

  it("valores malformados são ignorados sem quebrar a avaliação", () => {
    const c = gwsExemplar();
    c.politicas!.push(pg("security.session_controls", { webSessionDuration: "14 dias" }, "orgUnits/x"), pg("security.session_controls", { webSessionDuration: "s" }, "orgUnits/y"));
    expect(gws(c).constatacoes).toEqual([]);
  });

  it("apps não configurados com nível fora da lista segura: aponta", () => {
    const c = gwsExemplar();
    c.politicas = c.politicas!.map((p) => (p.tipo.startsWith("api_controls") ? { ...p, valor: { accessLevel: "ALLOW_ALL" } } : p));
    expect(chaves(gws(c))).toEqual(["GWS_APPS_NAO_CONFIGURADOS|gg|MEDIA"]);
  });

  it("sem permissão para a Policy API: todas as regras do Google ficam não avaliadas", () => {
    const r = gws({ fonte: "GOOGLE", politicas: null });
    expect(r.constatacoes).toEqual([]);
    expect(r.naoAvaliadas).toHaveLength(Object.values(REGRAS_TENANT).filter((x) => x.fonte === "GOOGLE").length);
    expect(r.naoAvaliadas.every((x) => x.conectorId === "gg")).toBe(true);
  });
});
