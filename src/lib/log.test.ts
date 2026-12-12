import { describe, expect, it } from "vitest";
import { _paraTeste } from "./log";

describe("logger: redação de campos sensíveis", () => {
  it("redige segredo, token e código em qualquer nível", () => {
    const saida = _paraTeste.redigir({
      operadorId: "abc",
      token: "eyJ...",
      detalhes: { codigo: "123456", clientSecret: "s", lista: [{ authorization: "Bearer x" }] },
    }) as Record<string, unknown>;
    expect(saida.operadorId).toBe("abc");
    expect(saida.token).toBe("[REDIGIDO]");
    expect(JSON.stringify(saida)).not.toMatch(/123456|Bearer|eyJ/);
  });

  it("corta textos longos", () => {
    const saida = _paraTeste.redigir({ x: "a".repeat(2000) }) as { x: string };
    expect(saida.x.length).toBeLessThan(510);
  });
});
