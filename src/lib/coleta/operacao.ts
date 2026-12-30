/**
 * Saúde da operação de coleta (issue #35): estado do coletor pelo heartbeat e
 * alerta de lacuna quando uma fonte fica tempo demais sem coleta concluída.
 *
 * A origem apaga os próprios logs depois de um tempo (retenção na origem). Se o
 * GovernorWeb ficar sem coletar por mais que isso, a atividade desse intervalo se
 * perde de vez. Por isso o alerta fica crítico na metade da retenção da origem.
 */

/** Retenção mínima dos logs de atividade na origem, em dias (cenário mais restrito). */
export const RETENCAO_ORIGEM_DIAS: ReadonlyMap<string, number> = new Map([
  // Entra ID sem licença P1/P2: logs de login e auditoria por 7 dias.
  ["MICROSOFT", 7],
  // Google Workspace: relatórios de atividade de login e do console por cerca de 6 meses.
  ["GOOGLE", 180],
  // Azure DevOps: o log de auditoria fica 90 dias (a coleta de eventos do DevOps entra depois).
  ["AZURE_DEVOPS", 90],
]);

/** Sem coleta concluída há mais de 24 horas já pede atenção. */
const ATENCAO_MS = 24 * 3_600_000;

export type NivelLacuna = "OK" | "ATENCAO" | "CRITICO";

export interface Lacuna {
  nivel: NivelLacuna;
  mensagem: string;
}

function horas(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  return h < 48 ? `${h} h` : `${Math.floor(h / 24)} dias`;
}

/**
 * Avalia a lacuna de uma fonte.
 * @param ultimaConcluida última coleta COMPLETA concluída (testes não contam)
 * @param criadoEm quando o conector foi cadastrado (fonte nova ainda não coletada)
 */
export function avaliarLacuna(tipo: string, ultimaConcluida: Date | null, criadoEm: Date, agora: Date): Lacuna {
  const retencaoMs = (RETENCAO_ORIGEM_DIAS.get(tipo) ?? 7) * 86_400_000;
  const desde = ultimaConcluida ?? criadoEm;
  const decorrido = agora.getTime() - desde.getTime();
  if (decorrido >= retencaoMs / 2) {
    return {
      nivel: "CRITICO",
      mensagem: ultimaConcluida
        ? `Sem coleta há ${horas(decorrido)}: a origem guarda a atividade por cerca de ${retencaoMs / 86_400_000} dias e o que passar disso se perde.`
        : `Nunca coletado desde o cadastro, há ${horas(decorrido)}.`,
    };
  }
  if (decorrido >= ATENCAO_MS) {
    return { nivel: "ATENCAO", mensagem: ultimaConcluida ? `Sem coleta há ${horas(decorrido)}.` : `Ainda não coletado (cadastrado há ${horas(decorrido)}).` };
  }
  return { nivel: "OK", mensagem: ultimaConcluida ? "Coleta em dia." : "Aguardando a primeira coleta." };
}

/** O coletor manda heartbeat a cada minuto; sem sinal por 3 minutos, consideramos parado. */
export const HEARTBEAT_MS = 60_000;
const SEM_SINAL_MS = 3 * HEARTBEAT_MS;

export type EstadoColetor = "ATIVO" | "SEM_SINAL" | "NUNCA";

export function estadoColetor(ultimoSinal: Date | null, agora: Date): EstadoColetor {
  if (!ultimoSinal) return "NUNCA";
  return agora.getTime() - ultimoSinal.getTime() <= SEM_SINAL_MS ? "ATIVO" : "SEM_SINAL";
}
