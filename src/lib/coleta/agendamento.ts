/**
 * Coleta agendada por conector. O intervalo mínimo é 1 hora: os logs de login e de auditoria
 * já vêm com sobreposição, e intervalos menores só aumentariam o throttling nas fontes.
 */
export const INTERVALOS_AGENDAMENTO = [1, 6, 12, 24] as const;
export type IntervaloAgendamento = (typeof INTERVALOS_AGENDAMENTO)[number];

export const ROTULO_INTERVALO: Record<IntervaloAgendamento, string> = { 1: "A cada hora", 6: "A cada 6 horas", 12: "A cada 12 horas", 24: "Diária" };

/**
 * Próxima coleta agendada prevista: intervalo depois da última coleta completa criada (manual ou
 * agendada); sem nenhuma, assim que o coletor conferir. Nulo para conector manual.
 */
export function proximaColetaAgendada(horas: number | null, ultimaCompletaCriadaEm: Date | null, agora: Date): Date | null {
  if (horas === null) return null;
  if (!ultimaCompletaCriadaEm) return agora;
  const proxima = new Date(ultimaCompletaCriadaEm.getTime() + horas * 3_600_000);
  return proxima < agora ? agora : proxima;
}
