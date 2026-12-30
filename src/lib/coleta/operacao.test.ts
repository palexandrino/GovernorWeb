import { describe, expect, it } from "vitest";
import { avaliarLacuna, estadoColetor } from "./operacao";

const AGORA = new Date("2026-12-31T12:00:00Z");
const antes = (horas: number) => new Date(AGORA.getTime() - horas * 3_600_000);

describe("lacuna de coleta", () => {
  it("Microsoft: em dia até 24 h, atenção depois, crítico na metade dos 7 dias de retenção", () => {
    expect(avaliarLacuna("MICROSOFT", antes(2), antes(100), AGORA).nivel).toBe("OK");
    expect(avaliarLacuna("MICROSOFT", antes(30), antes(100), AGORA).nivel).toBe("ATENCAO");
    expect(avaliarLacuna("MICROSOFT", antes(84), antes(100), AGORA).nivel).toBe("CRITICO");
  });

  it("Google: retenção longa, crítico só depois de 90 dias", () => {
    expect(avaliarLacuna("GOOGLE", antes(24 * 30), antes(24 * 400), AGORA).nivel).toBe("ATENCAO");
    expect(avaliarLacuna("GOOGLE", antes(24 * 91), antes(24 * 400), AGORA).nivel).toBe("CRITICO");
  });

  it("fonte nunca coletada conta a partir do cadastro", () => {
    expect(avaliarLacuna("MICROSOFT", null, antes(1), AGORA)).toMatchObject({ nivel: "OK", mensagem: "Aguardando a primeira coleta." });
    expect(avaliarLacuna("MICROSOFT", null, antes(30), AGORA).nivel).toBe("ATENCAO");
    expect(avaliarLacuna("MICROSOFT", null, antes(24 * 5), AGORA).mensagem).toMatch(/Nunca coletado/);
  });

  it("tipo desconhecido usa a retenção mais curta", () => {
    expect(avaliarLacuna("OUTRO", antes(90), antes(200), AGORA).nivel).toBe("CRITICO");
  });
});

describe("estado do coletor", () => {
  it("ativo com sinal recente, sem sinal depois de 3 minutos, nunca sem registro", () => {
    expect(estadoColetor(new Date(AGORA.getTime() - 60_000), AGORA)).toBe("ATIVO");
    expect(estadoColetor(new Date(AGORA.getTime() - 4 * 60_000), AGORA)).toBe("SEM_SINAL");
    expect(estadoColetor(null, AGORA)).toBe("NUNCA");
  });
});
