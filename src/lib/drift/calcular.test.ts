import { describe, expect, it } from "vitest";
import { calcularMudancas, calcularMudancasDerivadas, type EstadoAnterior, type PapelDerivado } from "./calcular";
import type { ContaColetada, PapelColetado, Snapshot } from "@/lib/coleta/tipos";
import { caberDetalhes, MAX_BYTES_DETALHES } from "./gravar";

const conta = (id: string, p: Partial<ContaColetada> = {}): ContaColetada => ({
  idExterno: id, login: `${id}@demo.example`, email: null, nomeExibicao: id, tipo: "USUARIO", habilitada: true, ultimoLoginEm: null, criadaNaOrigemEm: null,
  matricula: null, departamento: null, cargo: null, mfaRegistrado: true, mfaResistentePhishing: false, mfaMetodos: [], dados: {}, ...p,
});
const papel = (contaIdExterno: string, p: Partial<PapelColetado> = {}): PapelColetado => ({
  contaIdExterno, papelIdExterno: "role-sec", papelNome: "Security Administrator", escopo: "/", atribuicao: "ATIVA", privilegiado: true, terminaEm: null, ...p,
});
const snap = (p: Partial<Snapshot>): Snapshot => ({ contas: [], grupos: [], papeis: [], licencas: [], eventos: [], avisos: [], ...p });
const anterior = (p: Partial<EstadoAnterior> = {}): EstadoAnterior => ({
  contas: new Map([["ana", { habilitada: true, mfaRegistrado: true, removida: false }], ["bruno", { habilitada: false, mfaRegistrado: true, removida: false }]]),
  papeis: [{ contaIdExterno: "ana", papelIdExterno: "role-ga", papelNome: "Global Administrator", escopo: "/", atribuicao: "ATIVA" }],
  credenciais: new Map([["app-1", new Set(["cred-velha"])]]),
  tiposAplicativo: new Set(["REGISTRO"]),
  ...p,
});
const tipos = (m: ReturnType<typeof calcularMudancas>) => m.map((x) => x.tipo).sort();

describe("drift entre coletas", () => {
  it("a primeira coleta é só linha de base", () => {
    expect(calcularMudancas({ contas: new Map(), papeis: [], credenciais: new Map(), tiposAplicativo: new Set() }, snap({ contas: [conta("ana")], papeis: [papel("ana")] }), { linhaDeBase: true })).toEqual([]);
  });

  it("sem mudança, nada a registrar", () => {
    const s = snap({ contas: [conta("ana"), conta("bruno", { habilitada: false })], papeis: [papel("ana", { papelIdExterno: "role-ga", papelNome: "Global Administrator" })], aplicativos: [{ idExterno: "app-1", appId: null, nome: "App", tipo: "REGISTRO", doProprioTenant: true, habilitado: true, donos: [], criadoNaOrigemEm: null, credenciais: [{ idExterno: "cred-velha", tipo: "SEGREDO", nome: null, inicio: null, fim: null }] }] });
    expect(calcularMudancas(anterior(), s, { linhaDeBase: false })).toEqual([]);
  });

  it("aponta role concedida e removida, MFA removido, conta reativada e conta criada", () => {
    const s = snap({
      contas: [conta("ana", { mfaRegistrado: false }), conta("bruno", { habilitada: true }), conta("carla")],
      papeis: [papel("bruno")],
    });
    const m = calcularMudancas(anterior(), s, { linhaDeBase: false });
    expect(tipos(m)).toEqual(["CONTA_CRIADA", "CONTA_REATIVADA", "MFA_REMOVIDO", "PRIVILEGIO_CONCEDIDO", "PRIVILEGIO_REMOVIDO"]);
    const concedido = m.find((x) => x.tipo === "PRIVILEGIO_CONCEDIDO");
    expect(concedido).toMatchObject({ severidade: "ALTA", contaIdExterno: "bruno", detalhes: { papel: "Security Administrator", atribuicao: "ATIVA" } });
    expect(concedido?.titulo).toBe("Role privilegiada concedida: Security Administrator para bruno@demo.example");
    expect(m.find((x) => x.tipo === "MFA_REMOVIDO")?.severidade).toBe("ALTA");
  });

  it("role elegível que vira ativa conta como concessão nova", () => {
    const a = anterior({ papeis: [{ contaIdExterno: "ana", papelIdExterno: "role-ga", papelNome: "Global Administrator", escopo: "/", atribuicao: "ELEGIVEL" }] });
    const m = calcularMudancas(a, snap({ contas: [conta("ana"), conta("bruno", { habilitada: false })], papeis: [papel("ana", { papelIdExterno: "role-ga", papelNome: "Global Administrator" })] }), { linhaDeBase: false });
    expect(tipos(m)).toEqual(["PRIVILEGIO_CONCEDIDO", "PRIVILEGIO_REMOVIDO"]);
  });

  it("ativação do PIM (elegibilidade mantida) não é concessão nem remoção", () => {
    const elegivel = { contaIdExterno: "ana", papelIdExterno: "role-ga", papelNome: "Global Administrator", escopo: "/", atribuicao: "ELEGIVEL" };
    const contas = [conta("ana"), conta("bruno", { habilitada: false })];
    const ativou = calcularMudancas(anterior({ papeis: [elegivel] }), snap({ contas, papeis: [papel("ana", { papelIdExterno: "role-ga", papelNome: "Global Administrator", atribuicao: "ELEGIVEL" }), papel("ana", { papelIdExterno: "role-ga", papelNome: "Global Administrator" })] }), { linhaDeBase: false });
    expect(ativou).toEqual([]);
    const expirou = calcularMudancas(anterior({ papeis: [elegivel, { ...elegivel, atribuicao: "ATIVA" }] }), snap({ contas, papeis: [papel("ana", { papelIdExterno: "role-ga", papelNome: "Global Administrator", atribuicao: "ELEGIVEL" })] }), { linhaDeBase: false });
    expect(expirou).toEqual([]);
  });

  it("role não privilegiada não entra", () => {
    const m = calcularMudancas(anterior({ papeis: [] }), snap({ contas: [conta("ana"), conta("bruno", { habilitada: false })], papeis: [papel("ana", { privilegiado: false })] }), { linhaDeBase: false });
    expect(m).toEqual([]);
  });

  it("MFA desconhecido em qualquer lado não gera mudança", () => {
    const m = calcularMudancas(anterior(), snap({ contas: [conta("ana", { mfaRegistrado: null }), conta("bruno", { habilitada: false })], papeis: [papel("ana", { papelIdExterno: "role-ga", papelNome: "Global Administrator" })] }), { linhaDeBase: false });
    expect(m).toEqual([]);
  });

  it("coleta sem nenhuma role (falha de leitura) não vira remoção em massa", () => {
    const m = calcularMudancas(anterior(), snap({ contas: [conta("ana"), conta("bruno", { habilitada: false })], papeis: [] }), { linhaDeBase: false });
    expect(m).toEqual([]);
  });

  it("conta que saiu da coleta não gera remoção de role (já aparece como removida)", () => {
    const m = calcularMudancas(anterior(), snap({ contas: [conta("bruno", { habilitada: false })], papeis: [papel("bruno", { privilegiado: false })] }), { linhaDeBase: false });
    expect(tipos(m)).toEqual([]);
  });

  it("credencial nova em aplicativo, só com metadados, e nada quando a coleta não leu aplicativos", () => {
    const app = (creds: string[]) => ({ idExterno: "app-1", appId: null, nome: "App de Integração", tipo: "REGISTRO" as const, doProprioTenant: true, habilitado: true, donos: [], criadoNaOrigemEm: null, credenciais: creds.map((c) => ({ idExterno: c, tipo: "SEGREDO" as const, nome: "ci", inicio: null, fim: new Date("2027-06-30T00:00:00Z") })) });
    const base = { contas: [conta("ana"), conta("bruno", { habilitada: false })], papeis: [papel("ana", { papelIdExterno: "role-ga", papelNome: "Global Administrator" })] };
    const m = calcularMudancas(anterior(), snap({ ...base, aplicativos: [app(["cred-velha", "cred-nova"])] }), { linhaDeBase: false });
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ tipo: "CREDENCIAL_ADICIONADA", aplicativoIdExterno: "app-1", detalhes: { tipoCredencial: "SEGREDO", aplicativoNovo: false, expiraEm: "2027-06-30T00:00:00.000Z" } });
    expect(calcularMudancas(anterior(), snap(base), { linhaDeBase: false })).toEqual([]);
  });

  it("referências são estáveis (a chave não muda entre execuções da mesma coleta)", () => {
    const s = snap({ contas: [conta("ana", { mfaRegistrado: false }), conta("bruno", { habilitada: false })], papeis: [papel("ana", { papelIdExterno: "role-ga", papelNome: "Global Administrator" })] });
    expect(calcularMudancas(anterior(), s, { linhaDeBase: false }).map((m) => m.referencia)).toEqual(calcularMudancas(anterior(), s, { linhaDeBase: false }).map((m) => m.referencia));
  });
});

describe("drift: achados da revisão independente", () => {
  const contas = [conta("ana"), conta("bruno", { habilitada: false })];
  const ga = { papelIdExterno: "role-ga", papelNome: "Global Administrator" };
  const elegivelGa = { contaIdExterno: "ana", ...ga, escopo: "/", atribuicao: "ELEGIVEL" };

  it("ativa permanente dada a quem já é elegível aparece quando o Entra diz que não é ativação", () => {
    const m = calcularMudancas(anterior({ papeis: [elegivelGa] }), snap({ contas, papeis: [papel("ana", { ...ga, atribuicao: "ELEGIVEL" }), papel("ana", { ...ga, ativacaoPim: false })] }), { linhaDeBase: false });
    expect(tipos(m)).toEqual(["PRIVILEGIO_CONCEDIDO"]);
  });

  it("ativação marcada pelo Entra não é concessão", () => {
    const m = calcularMudancas(anterior({ papeis: [elegivelGa] }), snap({ contas, papeis: [papel("ana", { ...ga, atribuicao: "ELEGIVEL" }), papel("ana", { ...ga, ativacaoPim: true })] }), { linhaDeBase: false });
    expect(m).toEqual([]);
  });

  it("elegíveis não lidas (403 no PIM) não viram remoção, e as ativas continuam comparadas", () => {
    const m = calcularMudancas(
      anterior({ papeis: [elegivelGa, { contaIdExterno: "ana", papelIdExterno: "role-sec", papelNome: "Security Administrator", escopo: "/", atribuicao: "ELEGIVEL" }] }),
      snap({ contas, papeis: [papel("bruno", ga)], atribuicoesNaoLidas: ["ELEGIVEL"] }),
      { linhaDeBase: false },
    );
    expect(tipos(m)).toEqual(["PRIVILEGIO_CONCEDIDO"]);
    expect(m[0]?.contaIdExterno).toBe("bruno");
  });

  it("Super Admin do Google pelo roleId ou pelo isAdmin é a mesma role", () => {
    const antes = anterior({ papeis: [{ contaIdExterno: "ana", papelIdExterno: "91447453409034818", papelNome: "_SEED_ADMIN_ROLE", escopo: "/", atribuicao: "ATIVA" }] });
    const depois = snap({ contas, papeis: [papel("ana", { papelIdExterno: "super-admin", papelNome: "Super Admin" })], atribuicoesNaoLidas: ["ATIVA"] });
    expect(calcularMudancas(antes, depois, { linhaDeBase: false })).toEqual([]);
    // E na volta da leitura completa, também sem ruído.
    const volta = snap({ contas, papeis: [papel("ana", { papelIdExterno: "91447453409034818", papelNome: "_SEED_ADMIN_ROLE" })] });
    expect(calcularMudancas(anterior({ papeis: [{ contaIdExterno: "ana", papelIdExterno: "super-admin", papelNome: "Super Admin", escopo: "/", atribuicao: "ATIVA" }] }), volta, { linhaDeBase: false })).toEqual([]);
  });

  it("primeiro tipo de aplicativo lido é linha de base daquele tipo", () => {
    const sp = { idExterno: "sp-1", appId: null, nome: "SP", tipo: "SERVICE_PRINCIPAL" as const, doProprioTenant: false, habilitado: true, donos: [], criadoNaOrigemEm: null, credenciais: [{ idExterno: "c1", tipo: "CERTIFICADO" as const, nome: null, inicio: null, fim: null }] };
    const m = calcularMudancas(anterior({ papeis: [] }), snap({ contas, papeis: [], aplicativos: [sp] }), { linhaDeBase: false });
    expect(m.filter((x) => x.tipo === "CREDENCIAL_ADICIONADA")).toEqual([]);
  });

  it("roles derivadas de grupo do Entra: concessão e remoção; primeira derivação é linha de base", () => {
    const d = (conta: string, grupoBase = "pca"): PapelDerivado => ({ conectorId: "dv", contaIdExterno: conta, nomeConta: `${conta}@demo.example`, papelBase: grupoBase, papelNome: "Project Collection Administrators (pelo grupo do Entra TI)", escopo: "/" });
    expect(calcularMudancasDerivadas([], [d("ana")]).size).toBe(0);
    const r = calcularMudancasDerivadas([d("ana")], [d("ana"), d("bruno")]).get("dv") ?? [];
    expect(r.map((x) => x.tipo)).toEqual(["PRIVILEGIO_CONCEDIDO"]);
    expect(r[0]?.detalhes.viaGrupoEntra).toBe(true);
    expect((calcularMudancasDerivadas([d("ana"), d("bruno")], [d("ana")]).get("dv") ?? []).map((x) => x.tipo)).toEqual(["PRIVILEGIO_REMOVIDO"]);
  });
});

describe("detalhes dentro do limite do banco", () => {
  it("texto de vários bytes é encolhido antes de gravar, sem derrubar a coleta", () => {
    const grande = { papel: "😀".repeat(200), escopo: "😀".repeat(300), atribuicao: "ATIVA" };
    const r = caberDetalhes(grande);
    expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThanOrEqual(MAX_BYTES_DETALHES);
    expect(r.atribuicao).toBe("ATIVA");
    expect(caberDetalhes({ a: "curto" })).toEqual({ a: "curto" });
  });
});
