import { describe, expect, it } from "vitest";
import { cursorDe, lerFiltroTimeline, paramsDoFiltro, whereTimeline } from "./filtro-timeline";

const CONECTOR = "00000000-0000-0000-0000-0000000000aa";
const contas = [
  { id: "00000000-0000-0000-0000-000000000001", login: "Ana@Empresa-Demo.com.br", conectorId: CONECTOR },
  { id: "00000000-0000-0000-0000-000000000002", login: null, conectorId: CONECTOR },
];

describe("filtros da timeline", () => {
  it("valor inválido vira ausência de filtro, nunca erro", () => {
    const f = lerFiltroTimeline(new URLSearchParams("fonte=DROP TABLE&resultado=talvez&ip=999.1.1.1&de=2026-13-45&papel=root&antes=x"));
    expect(f).toEqual({ papel: "ator" });
  });

  it("aceita IPv4, IPv6, período e textos curtos; corta texto longo demais", () => {
    const f = lerFiltroTimeline({ ip: "2001:db8::1", de: "2026-12-01", ate: "2026-12-31", pais: "  BR ", aplicativo: "x".repeat(101) });
    expect(f).toMatchObject({ ip: "2001:db8::1", de: "2026-12-01", ate: "2026-12-31", pais: "BR" });
    expect(f.aplicativo).toBeUndefined();
    expect(lerFiltroTimeline(new URLSearchParams("ip=203.0.113.7")).ip).toBe("203.0.113.7");
  });

  it("chaves estranhas na URL não poluem o objeto", () => {
    const f = lerFiltroTimeline(new URLSearchParams("__proto__=x&constructor=y&fonte=ENTRA_LOGIN"));
    expect(f).toEqual({ papel: "ator", fonte: "ENTRA_LOGIN" });
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it("ator filtra pelas contas; alvo pelos logins; ambos junta os dois", () => {
    const ator = whereTimeline(lerFiltroTimeline({}), contas);
    expect(ator.AND[0]).toEqual({ contaId: { in: contas.map((c) => c.id) } });
    const alvo = whereTimeline(lerFiltroTimeline({ papel: "alvo" }), contas);
    // Alvo amarrado ao conector da conta, só do tipo usuário, login em minúsculas.
    expect(alvo.AND[0]).toEqual({ OR: [{ conectorId: CONECTOR, alvo: "ana@empresa-demo.com.br", detalhes: { path: ["tipoAlvo"], equals: "User" } }] });
    const semLogin = whereTimeline(lerFiltroTimeline({ papel: "alvo" }), [contas[1]!]);
    expect(semLogin.AND[0]).toEqual({ contaId: { in: [] } });
    const ambos = whereTimeline(lerFiltroTimeline({ papel: "ambos" }), contas);
    expect(ambos.AND[0]).toHaveProperty("OR");
  });

  it("período inclui o dia final inteiro", () => {
    const w = whereTimeline(lerFiltroTimeline({ de: "2026-12-01", ate: "2026-12-01" }), contas);
    expect(w.AND).toContainEqual({ ocorridoEm: { gte: new Date("2026-12-01T00:00:00Z"), lt: new Date("2026-12-02T00:00:00Z") } });
  });

  it("rejeita cursor malformado e data impossível", () => {
    expect(lerFiltroTimeline({ antes: "2026-12-30T::Z|------------------------------------" }).antes).toBeUndefined();
    expect(lerFiltroTimeline({ antes: "2026-12-30T10:00:00.000Z|nao-e-uuid" }).antes).toBeUndefined();
    expect(lerFiltroTimeline({ de: "2026-02-31" }).de).toBeUndefined();
    expect(lerFiltroTimeline({ de: "2028-02-29" }).de).toBe("2028-02-29");
  });

  it("cursor ida e volta", () => {
    const c = cursorDe({ ocorridoEm: new Date("2026-12-30T10:00:00.000Z"), id: "11111111-2222-3333-4444-555555555555" });
    const f = lerFiltroTimeline({ antes: c });
    expect(f.antes).toBe(c);
    expect(whereTimeline(f, contas).AND.at(-1)).toHaveProperty("OR");
  });

  it("parâmetros para links omitem o padrão e o cursor", () => {
    const f = lerFiltroTimeline({ fonte: "GOOGLE_LOGIN", papel: "ator", antes: cursorDe({ ocorridoEm: new Date(), id: "11111111-2222-3333-4444-555555555555" }) });
    expect(paramsDoFiltro(f).toString()).toBe("fonte=GOOGLE_LOGIN");
    expect(paramsDoFiltro(f, { resultado: "FALHA" }).toString()).toBe("fonte=GOOGLE_LOGIN&resultado=FALHA");
  });
});
