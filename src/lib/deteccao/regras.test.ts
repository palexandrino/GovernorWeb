import { describe, expect, it } from "vitest";
import { avaliarDeteccoes, bate, GLOBAL_ADMIN_TEMPLATE, REGRAS_DETECCAO, type EventoParaDeteccao } from "./regras";
import { limitarEvidencia, MAX_BYTES_EVIDENCIA, suprimirRepetidas } from "./gravar";
import { detalhesAuditoria } from "@/lib/coleta/microsoft/coletor";
import { permissoesAltasEm } from "./permissoes";

const T0 = new Date("2027-01-04T12:00:00Z");
const min = (n: number) => new Date(T0.getTime() + n * 60_000);
let seq = 0;

function ev(p: Partial<EventoParaDeteccao>): EventoParaDeteccao {
  seq++;
  return {
    idExterno: `ev-${seq}`,
    conectorId: "conector-ms",
    contaId: "conta-a",
    contaAlvoId: null,
    ocorridoEm: T0,
    fonte: "ENTRA_LOGIN",
    classeUid: 3002,
    atividade: "Login",
    resultado: "SUCESSO",
    atorLogin: "ana@demo.example",
    alvo: null,
    ip: "203.0.113.10",
    pais: "BR",
    aplicativo: "Office 365",
    detalhes: {},
    ...p,
  };
}

const deteccoesDe = (eventos: EventoParaDeteccao[], id: string, ultimos = new Map()) => avaliarDeteccoes(eventos, ultimos).deteccoes.filter((d) => d.regra === id);

describe("seleção", () => {
  it("detalheTem compara termos inteiros, sem confundir Mail.ReadBasic com Mail.Read", () => {
    const s = { detalheTem: { permissoes: ["Mail.Read"] } };
    expect(bate(ev({ detalhes: { permissoes: "Scope: Mail.ReadBasic User.Read, CreatedDateTime" } }), s)).toBe(false);
    expect(bate(ev({ detalhes: { permissoes: "Scope: offline_access mail.read, CreatedDateTime" } }), s)).toBe(true);
  });
  it("detalheExceto exclui", () => {
    expect(bate(ev({ detalhes: { codigoErro: 50074 } }), { detalheExceto: { codigoErro: [50074] } })).toBe(false);
  });
  it("todas as regras têm id único, MITRE e recomendação", () => {
    const ids = REGRAS_DETECCAO.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of REGRAS_DETECCAO) {
      const [tecnica, sub] = r.mitre.id.split(".");
      expect(tecnica).toMatch(/^T\d{4}$/);
      if (sub !== undefined) expect(sub).toMatch(/^\d{3}$/);
      expect(r.recomendacao.length).toBeGreaterThan(20);
      expect(r.id).toMatch(/^[A-Z0-9_]{3,60}$/);
    }
  });
});

describe("viagem impossível", () => {
  it("dispara com países diferentes em menos de 2 h", () => {
    const d = deteccoesDe([ev({ pais: "BR", ocorridoEm: min(0) }), ev({ pais: "RU", ocorridoEm: min(50), ip: "198.51.100.7" })], "VIAGEM_IMPOSSIVEL");
    expect(d).toHaveLength(1);
    expect(d[0]?.detalhes).toMatchObject({ paisAnterior: "BR", paisAtual: "RU", minutos: 50, ipAtual: "198.51.100.7" });
    expect(d[0]?.contaId).toBe("conta-a");
  });
  it("não dispara no mesmo país, acima da janela, em login com falha ou sem país", () => {
    expect(deteccoesDe([ev({ pais: "BR", ocorridoEm: min(0) }), ev({ pais: "BR", ocorridoEm: min(10) })], "VIAGEM_IMPOSSIVEL")).toHaveLength(0);
    expect(deteccoesDe([ev({ pais: "BR", ocorridoEm: min(0) }), ev({ pais: "PT", ocorridoEm: min(121) })], "VIAGEM_IMPOSSIVEL")).toHaveLength(0);
    expect(deteccoesDe([ev({ pais: "BR", ocorridoEm: min(0) }), ev({ pais: "RU", ocorridoEm: min(5), resultado: "FALHA" })], "VIAGEM_IMPOSSIVEL")).toHaveLength(0);
    expect(deteccoesDe([ev({ pais: "BR", ocorridoEm: min(0) }), ev({ pais: null, ocorridoEm: min(5) })], "VIAGEM_IMPOSSIVEL")).toHaveLength(0);
  });
  it("não mistura contas diferentes", () => {
    expect(deteccoesDe([ev({ pais: "BR", contaId: "a" }), ev({ pais: "RU", contaId: "b", ocorridoEm: min(5) })], "VIAGEM_IMPOSSIVEL")).toHaveLength(0);
  });
  it("correlaciona com o último login da coleta anterior e devolve o novo estado", () => {
    const ultimos = new Map([["conta-a", { contaId: "conta-a", ocorridoEm: min(-30), pais: "BR" }]]);
    const r = avaliarDeteccoes([ev({ pais: "US", ocorridoEm: min(20) })], ultimos);
    expect(r.deteccoes.filter((d) => d.regra === "VIAGEM_IMPOSSIVEL")).toHaveLength(1);
    expect(r.ultimos).toEqual([{ contaId: "conta-a", ocorridoEm: min(20), pais: "US" }]);
  });
  it("estado mais novo que os eventos (coleta sobreposta) não dispara de novo nem regride", () => {
    const ultimos = new Map([["conta-a", { contaId: "conta-a", ocorridoEm: min(50), pais: "RU" }]]);
    const r = avaliarDeteccoes([ev({ pais: "BR", ocorridoEm: min(0) }), ev({ pais: "RU", ocorridoEm: min(50), idExterno: "x" })], ultimos);
    // O par BR → RU continua sendo a mesma ocorrência (mesma chave); o estado não muda.
    expect(r.deteccoes.filter((d) => d.regra === "VIAGEM_IMPOSSIVEL").map((d) => d.chave)).toEqual(["conector-ms:x"]);
    expect(r.ultimos).toEqual([]);
  });
});

describe("força bruta seguida de sucesso", () => {
  const falha = (n: number, extra: Partial<EventoParaDeteccao> = {}) => ev({ resultado: "FALHA", detalhes: { codigoErro: 50126 }, ocorridoEm: min(n), ...extra });
  it("dispara com 10 senhas erradas e sucesso em 30 min", () => {
    const eventos = [...Array.from({ length: 10 }, (_, i) => falha(i)), ev({ ocorridoEm: min(12), idExterno: "ok" })];
    const d = deteccoesDe(eventos, "FORCA_BRUTA_SUCESSO");
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ chave: "conector-ms:ok", detalhes: { falhas: 10 } });
  });
  it("não dispara com 9 falhas, falhas fora da janela ou interrupções de MFA", () => {
    expect(deteccoesDe([...Array.from({ length: 9 }, (_, i) => falha(i)), ev({ ocorridoEm: min(12) })], "FORCA_BRUTA_SUCESSO")).toHaveLength(0);
    expect(deteccoesDe([...Array.from({ length: 10 }, (_, i) => falha(i)), ev({ ocorridoEm: min(45) })], "FORCA_BRUTA_SUCESSO")).toHaveLength(0);
    const interrupcoes = Array.from({ length: 12 }, (_, i) => ev({ resultado: "FALHA", detalhes: { codigoErro: 50074 }, ocorridoEm: min(i) }));
    expect(deteccoesDe([...interrupcoes, ev({ ocorridoEm: min(13) })], "FORCA_BRUTA_SUCESSO")).toHaveLength(0);
  });
  it("vários ciclos na mesma janela viram uma detecção", () => {
    const ciclo = (base: number) => [...Array.from({ length: 10 }, (_, i) => falha(base + i * 0.5)), ev({ ocorridoEm: min(base + 6) })];
    expect(deteccoesDe([...ciclo(0), ...ciclo(8), ...ciclo(16)], "FORCA_BRUTA_SUCESSO")).toHaveLength(1);
    // Fora da janela de 30 minutos, um novo ciclo é outra detecção.
    expect(deteccoesDe([...ciclo(0), ...ciclo(60)], "FORCA_BRUTA_SUCESSO")).toHaveLength(2);
  });
  it("funciona com os nomes de evento do Google", () => {
    const g = (n: number, atividade: string) => ev({ fonte: "GOOGLE_LOGIN", atividade, resultado: atividade === "login_success" ? "SUCESSO" : "FALHA", ocorridoEm: min(n), pais: null });
    const eventos = [...Array.from({ length: 10 }, (_, i) => g(i, "login_failure")), g(11, "login_success")];
    expect(deteccoesDe(eventos, "FORCA_BRUTA_SUCESSO")).toHaveLength(1);
  });
});

describe("rajada de MFA", () => {
  const negado = (n: number) => ev({ resultado: "FALHA", detalhes: { codigoErro: 500121 }, ocorridoEm: min(n) });
  it("dispara uma vez por rajada", () => {
    const d = deteccoesDe(Array.from({ length: 9 }, (_, i) => negado(i)), "RAJADA_MFA");
    expect(d).toHaveLength(1);
    expect(d[0]?.detalhes).toMatchObject({ ocorrencias: 5, janelaMinutos: 15 });
  });
  it("dispara de novo numa rajada separada e não dispara com 4", () => {
    const duas = [...Array.from({ length: 5 }, (_, i) => negado(i)), ...Array.from({ length: 5 }, (_, i) => negado(60 + i))];
    expect(deteccoesDe(duas, "RAJADA_MFA")).toHaveLength(2);
    expect(deteccoesDe(Array.from({ length: 4 }, (_, i) => negado(i)), "RAJADA_MFA")).toHaveLength(0);
  });
});

describe("role privilegiada atribuída", () => {
  const atribuicao = (p: Partial<EventoParaDeteccao["detalhes"]>, atividade = "Add member to role") =>
    ev({ fonte: "ENTRA_AUDITORIA", classeUid: 3005, atividade, contaId: "conta-admin", contaAlvoId: "conta-alvo", alvo: "bruno@demo.example", pais: null, detalhes: { papelPrivilegiado: true, papelNome: "Security Administrator", papelTemplate: "194ae4cb-b126-40b2-bd5b-6091b380977d", ...p } });
  it("aponta a conta que recebeu a role", () => {
    const d = deteccoesDe([atribuicao({})], "NOVO_ADMIN");
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ contaId: "conta-alvo", severidade: "ALTA" });
    expect(d[0]?.titulo).toContain("Security Administrator");
  });
  it("Global Administrator é crítica; role comum e ativação de PIM não disparam", () => {
    expect(deteccoesDe([atribuicao({ papelTemplate: GLOBAL_ADMIN_TEMPLATE, papelNome: "Global Administrator" })], "NOVO_ADMIN")[0]?.severidade).toBe("CRITICA");
    expect(deteccoesDe([atribuicao({ papelPrivilegiado: false })], "NOVO_ADMIN")).toHaveLength(0);
    expect(deteccoesDe([atribuicao({}, "Add member to role completed (PIM activation)")], "NOVO_ADMIN")).toHaveLength(0);
    expect(deteccoesDe([atribuicao({}, "Add eligible member to role in PIM completed (permanent)")], "NOVO_ADMIN")).toHaveLength(1);
  });
  it("ativação de role elegível replicada pelo MS-PIM no diretório não dispara", () => {
    expect(deteccoesDe([atribuicao({ iniciadoPorApp: "MS-PIM" })], "NOVO_ADMIN")).toHaveLength(0);
    expect(deteccoesDe([atribuicao({ iniciadoPorApp: "Microsoft Graph" })], "NOVO_ADMIN")).toHaveLength(1);
  });
  it("Google: ASSIGN_ROLE", () => {
    const d = deteccoesDe([ev({ fonte: "GOOGLE_ADMIN", classeUid: 3005, atividade: "ASSIGN_ROLE", contaAlvoId: "conta-g", alvo: "carla@demo.example", detalhes: { ROLE_NAME: "_SEED_ADMIN_ROLE" } })], "NOVO_ADMIN");
    expect(d[0]).toMatchObject({ contaId: "conta-g", detalhes: { papel: "_SEED_ADMIN_ROLE" } });
  });
});

describe("consentimento com permissão alta", () => {
  const consent = (permissoes: string, resultado: "SUCESSO" | "FALHA" = "SUCESSO", atividade = "Consent to application") =>
    ev({ fonte: "ENTRA_AUDITORIA", classeUid: 6003, atividade, resultado, alvo: "App Desconhecido", pais: null, detalhes: { permissoes, permissoesAltas: permissoesAltasEm(permissoes).join(" ") || null, consentimentoAdmin: false } });
  it("dispara para e-mail ou arquivos e aponta quem consentiu", () => {
    const d = deteccoesDe([consent("[[Scope: Mail.ReadWrite offline_access User.Read, CreatedDateTime: ]]")], "CONSENTIMENTO_PERMISSAO_ALTA");
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ contaId: "conta-a", titulo: "Consentimento de aplicativo com permissão alta: App Desconhecido" });
  });
  it("concessão delegada por API e permissão de aplicação também disparam", () => {
    expect(deteccoesDe([consent("Mail.Read offline_access", "SUCESSO", "Add delegated permission grant")], "CONSENTIMENTO_PERMISSAO_ALTA")).toHaveLength(1);
    expect(deteccoesDe([consent("full_access_as_app", "SUCESSO", "Add app role assignment to service principal")], "CONSENTIMENTO_PERMISSAO_ALTA")).toHaveLength(1);
  });
  it("não dispara para permissão básica ou consentimento que falhou", () => {
    expect(deteccoesDe([consent("Scope: User.Read openid profile email")], "CONSENTIMENTO_PERMISSAO_ALTA")).toHaveLength(0);
    expect(deteccoesDe([consent("Scope: Files.ReadWrite.All", "FALHA")], "CONSENTIMENTO_PERMISSAO_ALTA")).toHaveLength(0);
  });
});

describe("idempotência e supressão", () => {
  it("o mesmo evento visto duas vezes no lote vira uma detecção", () => {
    const a = ev({ pais: "BR", ocorridoEm: min(0) });
    const b = ev({ pais: "RU", ocorridoEm: min(10) });
    expect(deteccoesDe([a, b, { ...b }], "VIAGEM_IMPOSSIVEL")).toHaveLength(1);
  });
  it("suprime rajada já registrada com outro evento de gatilho, mas não outras regras", () => {
    const nova = { regra: "RAJADA_MFA", chave: "c:novo", severidade: "ALTA" as const, titulo: "x", contaId: "conta-a", conectorId: "c", ocorridaEm: min(5), detalhes: {} };
    const existente = { regra: "RAJADA_MFA", chave: "c:velho", contaId: "conta-a", ocorridaEm: min(0) };
    expect(suprimirRepetidas([nova], [existente])).toHaveLength(0);
    expect(suprimirRepetidas([nova], [{ ...existente, ocorridaEm: min(-30) }])).toHaveLength(1);
    expect(suprimirRepetidas([{ ...nova, regra: "NOVO_ADMIN" }], [{ ...existente, regra: "NOVO_ADMIN" }])).toHaveLength(1);
  });
});

describe("detalhes da auditoria do Entra", () => {
  it("extrai a role atribuída e diz se é privilegiada", () => {
    const d = detalhesAuditoria([
      { type: "User", userPrincipalName: "bruno@demo.example", modifiedProperties: [{ displayName: "Role.TemplateId", newValue: `"${GLOBAL_ADMIN_TEMPLATE}"` }, { displayName: "Role.DisplayName", newValue: '"Global Administrator"' }] },
    ]);
    expect(d).toEqual({ papelTemplate: GLOBAL_ADMIN_TEMPLATE, papelNome: "Global Administrator", papelPrivilegiado: true });
  });
  it("usa o recurso do tipo Role quando não há propriedades (PIM)", () => {
    expect(detalhesAuditoria([{ type: "Role", id: "88d8e3e3-8f55-4a1e-953a-9b9898b8876b", displayName: "Directory Readers" }])).toMatchObject({ papelNome: "Directory Readers", papelPrivilegiado: false });
  });
  it("extrai as permissões e o consentimento de admin", () => {
    const d = detalhesAuditoria([
      { type: "ServicePrincipal", displayName: "App", modifiedProperties: [{ displayName: "ConsentAction.Permissions", newValue: "[] => [[Scope: Mail.Read, ]]" }, { displayName: "ConsentContext.IsAdminConsent", newValue: '"True"' }] },
    ]);
    expect(d).toEqual({ permissoesAltas: "Mail.Read", permissoes: "[] => [[Scope: Mail.Read, ]]", consentimentoAdmin: true });
  });
  it("avalia o texto inteiro (permissão depois do caractere 1000) e só o lado novo da mudança", () => {
    const grantGrande = `[[Id: ${"x".repeat(1200)}, Scope: User.Read Mail.ReadWrite, ]]`;
    const d = detalhesAuditoria([{ type: "ServicePrincipal", modifiedProperties: [{ displayName: "ConsentAction.Permissions", newValue: `[] => ${grantGrande}` }] }]);
    expect(d.permissoesAltas).toBe("Mail.ReadWrite");
    expect(String(d.permissoes).length).toBeLessThanOrEqual(1000);
    // Grant antigo já tinha Files.Read.All; o novo só acrescenta User.Read: nada alto foi concedido agora.
    expect(permissoesAltasEm("[[Scope: Files.Read.All]] => [[Scope: User.Read]]")).toEqual([]);
  });
  it("lê a concessão delegada e a permissão de aplicação", () => {
    expect(detalhesAuditoria([{ type: "ServicePrincipal", modifiedProperties: [{ displayName: "DelegatedPermissionGrant.Scope", newValue: '"Files.ReadWrite.All openid"' }] }]).permissoesAltas).toBe("Files.ReadWrite.All");
    expect(detalhesAuditoria([{ type: "ServicePrincipal", modifiedProperties: [{ displayName: "AppRole.Value", newValue: '"full_access_as_app"' }] }]).permissoesAltas).toBe("full_access_as_app");
  });
  it("guarda o app que fez a atribuição de role", () => {
    expect(detalhesAuditoria([{ type: "Role", id: GLOBAL_ADMIN_TEMPLATE, displayName: "Global Administrator" }], "MS-PIM")).toMatchObject({ iniciadoPorApp: "MS-PIM", papelPrivilegiado: true });
  });
  it("sem nada relevante, não acrescenta campos", () => {
    expect(detalhesAuditoria([{ type: "User", displayName: "x" }])).toEqual({});
  });
});

describe("tamanho da evidência", () => {
  it("texto externo com caracteres de vários bytes não estoura o teto da coluna", () => {
    const enorme = "😈".repeat(400);
    const d = deteccoesDe(
      [ev({ fonte: "ENTRA_AUDITORIA", classeUid: 6003, atividade: "Consent to application", alvo: enorme, atorLogin: enorme, pais: null, detalhes: { permissoes: `Scope: Mail.Read ${enorme}`, permissoesAltas: "Mail.Read" } })],
      "CONSENTIMENTO_PERMISSAO_ALTA",
    );
    expect(d).toHaveLength(1);
    const limitada = limitarEvidencia(d[0]?.detalhes ?? {});
    expect(Buffer.byteLength(JSON.stringify(limitada), "utf8")).toBeLessThanOrEqual(MAX_BYTES_EVIDENCIA);
    expect(limitada.permissoes).toBeTypeOf("string");
  });
  it("evidência pequena passa intacta", () => {
    expect(limitarEvidencia({ a: "x", n: 1, b: true })).toEqual({ a: "x", n: 1, b: true });
  });
});
