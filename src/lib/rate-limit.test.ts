import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { consumir, temSaldo } = await import("./rate-limit");

describe("rate limit", () => {
  it("temSaldo consulta sem consumir", () => {
    const chave = `t-${Math.random()}`;
    expect(temSaldo(chave, 2)).toBe(true);
    expect(temSaldo(chave, 2)).toBe(true);
    consumir(chave, 2, 60_000);
    consumir(chave, 2, 60_000);
    expect(temSaldo(chave, 2)).toBe(false);
  });

  it("bloqueia depois do limite", () => {
    const chave = `t-${Math.random()}`;
    expect(consumir(chave, 1, 60_000).permitido).toBe(true);
    expect(consumir(chave, 1, 60_000).permitido).toBe(false);
  });
});
