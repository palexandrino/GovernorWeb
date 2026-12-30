import { describe, expect, it } from "vitest";
import { diasAte, situacaoCredencial } from "./recursos";

const AGORA = new Date("2026-12-30T12:00:00Z");
const em = (d: number) => new Date(AGORA.getTime() + d * 86_400_000);

describe("situação da credencial", () => {
  it("classifica pela mesma janela de 30 dias da regra", () => {
    expect(situacaoCredencial(null, AGORA)).toBe("SEM_DATA");
    expect(situacaoCredencial(em(-1), AGORA)).toBe("VENCIDA");
    expect(situacaoCredencial(AGORA, AGORA)).toBe("VENCIDA");
    expect(situacaoCredencial(em(30), AGORA)).toBe("VENCENDO");
    expect(situacaoCredencial(em(31), AGORA)).toBe("VALIDA");
    expect(diasAte(em(-5), AGORA)).toBe(-5);
  });
});
