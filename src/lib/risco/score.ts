/**
 * Score de risco por pessoa (M12), de 0 a 100, explicável: cada fator diz quantos pontos somou.
 *
 *   Privilégio  até 30  role privilegiada ativa (30) ou só elegível no PIM (15)
 *   Exposição   até 30  constatações de postura abertas (crítica 15, alta 8, média 3, baixa 1)
 *   Detecções   até 40  detecções dos últimos 30 dias, menos falso positivo (crítica 30, alta 20, média 8, baixa 3)
 *   Agravante   +10     conta privilegiada com detecção (o alvo mais valioso com sinal de ataque)
 *
 * Os pesos seguem a lógica dos produtos de ITDR: privilégio é o impacto, postura é a
 * probabilidade e detecção é o sinal de que algo já está acontecendo.
 */
import type { Severidade } from "@/lib/postura/regras";

export type Faixa = "BAIXO" | "MEDIO" | "ALTO" | "CRITICO";
export type Contagem = Partial<Record<Severidade, number>>;

export interface EntradaRisco {
  privilegioAtivo: boolean;
  privilegioElegivel: boolean;
  constatacoes: Contagem;
  deteccoes: Contagem;
}

export interface Fator {
  rotulo: string;
  pontos: number;
  detalhe: string;
}

export interface Risco {
  score: number;
  faixa: Faixa;
  fatores: Fator[];
}

export const JANELA_DETECCOES_DIAS = 30;

// Severidade → [peso de constatação, peso de detecção, nome], da mais grave para a mais leve.
const SEVERIDADES: readonly (readonly [Severidade, number, number, string, string])[] = [
  ["CRITICA", 15, 30, "crítica", "críticas"],
  ["ALTA", 8, 20, "alta", "altas"],
  ["MEDIA", 3, 8, "média", "médias"],
  ["BAIXA", 1, 3, "baixa", "baixas"],
];

function somar(c: Contagem, tipo: "constatacao" | "deteccao", teto: number): { pontos: number; total: number; texto: string } {
  const valores = new Map(Object.entries(c));
  let pontos = 0;
  let total = 0;
  const partes: string[] = [];
  for (const [s, pesoConstatacao, pesoDeteccao, singular, plural] of SEVERIDADES) {
    const n = Math.max(0, Math.floor(valores.get(s) ?? 0));
    if (!n) continue;
    pontos += n * (tipo === "constatacao" ? pesoConstatacao : pesoDeteccao);
    total += n;
    partes.push(`${n} ${n === 1 ? singular : plural}`);
  }
  return { pontos: Math.min(teto, pontos), total, texto: partes.join(", ") };
}

export function faixaDoScore(score: number): Faixa {
  if (score >= 75) return "CRITICO";
  if (score >= 50) return "ALTO";
  if (score >= 25) return "MEDIO";
  return "BAIXO";
}

export function calcularRisco(e: EntradaRisco): Risco {
  const fatores: Fator[] = [];
  if (e.privilegioAtivo) fatores.push({ rotulo: "Privilégio", pontos: 30, detalhe: "Role privilegiada ativa" });
  else if (e.privilegioElegivel) fatores.push({ rotulo: "Privilégio", pontos: 15, detalhe: "Role privilegiada elegível no PIM" });

  const exp = somar(e.constatacoes, "constatacao", 30);
  if (exp.total) fatores.push({ rotulo: "Exposição", pontos: exp.pontos, detalhe: `${exp.total} ${exp.total === 1 ? "constatação aberta" : "constatações abertas"}: ${exp.texto}` });

  const det = somar(e.deteccoes, "deteccao", 40);
  if (det.total) fatores.push({ rotulo: "Detecções", pontos: det.pontos, detalhe: `${det.total} ${det.total === 1 ? "detecção" : "detecções"} nos últimos ${JANELA_DETECCOES_DIAS} dias: ${det.texto}` });

  if (det.total && (e.privilegioAtivo || e.privilegioElegivel)) {
    fatores.push({ rotulo: "Agravante", pontos: 10, detalhe: "Conta privilegiada com detecção recente" });
  }

  const score = Math.min(100, fatores.reduce((s, f) => s + f.pontos, 0));
  return { score, faixa: faixaDoScore(score), fatores };
}

export const RISCO_ZERO: Risco = { score: 0, faixa: "BAIXO", fatores: [] };
