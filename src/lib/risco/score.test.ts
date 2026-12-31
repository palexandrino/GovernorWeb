import { describe, expect, it } from "vitest";
import { calcularRisco, faixaDoScore } from "./score";

describe("score de risco", () => {
  it("sem fatores é zero e baixo", () => {
    expect(calcularRisco({ privilegioAtivo: false, privilegioElegivel: false, constatacoes: {}, deteccoes: {} })).toEqual({ score: 0, faixa: "BAIXO", fatores: [] });
  });
  it("soma os fatores e explica cada um", () => {
    const r = calcularRisco({ privilegioAtivo: true, privilegioElegivel: false, constatacoes: { ALTA: 1, BAIXA: 2 }, deteccoes: { ALTA: 1 } });
    expect(r.fatores.map((f) => [f.rotulo, f.pontos])).toEqual([["Privilégio", 30], ["Exposição", 10], ["Detecções", 20], ["Agravante", 10]]);
    expect(r).toMatchObject({ score: 70, faixa: "ALTO" });
    expect(r.fatores[1]?.detalhe).toBe("3 constatações abertas: 1 alta, 2 baixas");
  });
  it("respeita os tetos de cada fator e do total", () => {
    const r = calcularRisco({ privilegioAtivo: true, privilegioElegivel: true, constatacoes: { CRITICA: 9 }, deteccoes: { CRITICA: 9 } });
    expect(r.fatores.find((f) => f.rotulo === "Exposição")?.pontos).toBe(30);
    expect(r.fatores.find((f) => f.rotulo === "Detecções")?.pontos).toBe(40);
    expect(r.score).toBe(100);
    expect(r.faixa).toBe("CRITICO");
  });
  it("elegível pesa metade e também agrava com detecção", () => {
    const r = calcularRisco({ privilegioAtivo: false, privilegioElegivel: true, constatacoes: {}, deteccoes: { MEDIA: 1 } });
    expect(r.score).toBe(15 + 8 + 10);
  });
  it("ignora contagens negativas ou fracionadas", () => {
    expect(calcularRisco({ privilegioAtivo: false, privilegioElegivel: false, constatacoes: { ALTA: -3 }, deteccoes: { BAIXA: 1.7 } }).score).toBe(3);
  });
  it("faixas", () => {
    expect([0, 24, 25, 49, 50, 74, 75, 100].map(faixaDoScore)).toEqual(["BAIXO", "BAIXO", "MEDIO", "MEDIO", "ALTO", "ALTO", "CRITICO", "CRITICO"]);
  });
});
