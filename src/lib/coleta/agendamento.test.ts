import { describe, expect, it } from "vitest";
import { proximaColetaAgendada } from "./agendamento";

const agora = new Date("2026-12-31T12:00:00Z");

describe("próxima coleta agendada", () => {
  it("manual não tem próxima; sem coleta anterior, é agora", () => {
    expect(proximaColetaAgendada(null, null, agora)).toBeNull();
    expect(proximaColetaAgendada(6, null, agora)).toEqual(agora);
  });

  it("intervalo depois da última coleta criada; vencida vira agora", () => {
    expect(proximaColetaAgendada(6, new Date("2026-12-31T10:00:00Z"), agora)).toEqual(new Date("2026-12-31T16:00:00Z"));
    expect(proximaColetaAgendada(1, new Date("2026-12-31T08:00:00Z"), agora)).toEqual(agora);
  });
});
