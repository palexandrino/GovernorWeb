// Apresentação de aplicativos e devices (funções puras, testáveis sem banco).

export type SituacaoCredencial = "VENCIDA" | "VENCENDO" | "VALIDA" | "SEM_DATA";

const DIA_MS = 86_400_000;

/** Mesma janela da regra CREDENCIAL_VENCENDO (30 dias). */
export function situacaoCredencial(fim: Date | null, agora: Date): SituacaoCredencial {
  if (!fim) return "SEM_DATA";
  const t = fim.getTime() - agora.getTime();
  if (t <= 0) return "VENCIDA";
  return t <= 30 * DIA_MS ? "VENCENDO" : "VALIDA";
}

/** Dias até o vencimento (negativo = vencida há N dias). */
export function diasAte(fim: Date, agora: Date): number {
  return Math.round((fim.getTime() - agora.getTime()) / DIA_MS);
}

export const ROTULO_ORIGEM_DISPOSITIVO = new Map([
  ["ENTRA", "Entra ID"],
  ["INTUNE", "Intune"],
  ["GOOGLE_MOVEL", "Google (móvel)"],
  ["GOOGLE_CHROMEOS", "Google (ChromeOS)"],
]);

export const ROTULO_CONFORMIDADE = new Map([
  ["CONFORME", "Conforme"],
  ["NAO_CONFORME", "Fora de conformidade"],
  ["DESCONHECIDA", "Sem informação"],
]);
