/**
 * Situação da âncora externa de uma organização, para a tela de configurações.
 *
 * A tela lê o próprio banco (auditoria_ancora e registro_auditoria), então serve contra falha
 * operacional e contra quem só tem a role da aplicação, não contra a role dona: a prova contra
 * ela é a verificação com as âncoras guardadas fora (npm run auditoria:verificar).
 *
 * A âncora durável só é gravada quando a cabeça muda; o problema é haver registro sem âncora há
 * mais tempo que o esperado, ou a cabeça atual não bater com a última âncora.
 */

/** Intervalo padrão do coletor é 1 hora; três rodadas perdidas viram alerta. */
export const LIMITE_ATRASO_ANCORA_MS = 3 * 3_600_000;

export type SituacaoAncora = "SEM_REGISTROS" | "EM_DIA" | "PENDENTE" | "ATRASADA" | "DIVERGENTE";

export function situacaoAncora(entrada: {
  cabecaSeq: bigint | null;
  ancoraSeq: bigint | null;
  /** Hash da última âncora e o hash que o banco tem hoje na mesma sequência (hex), se houver âncora. */
  ancoraHash?: string | null;
  hashAtualNaSeqAncorada?: string | null;
  /** Horário do primeiro registro depois da última âncora (ou do primeiro registro, se nunca houve âncora). */
  primeiroPendenteEm: Date | null;
  agora: Date;
}): SituacaoAncora {
  if (entrada.ancoraSeq !== null) {
    // Cabeça antes da última âncora (corte ou restauração) ou hash diferente na sequência ancorada.
    if (entrada.cabecaSeq === null || entrada.cabecaSeq < entrada.ancoraSeq) return "DIVERGENTE";
    if (entrada.ancoraHash && entrada.hashAtualNaSeqAncorada !== entrada.ancoraHash) return "DIVERGENTE";
  }
  if (entrada.cabecaSeq === null) return "SEM_REGISTROS";
  if (entrada.ancoraSeq !== null && entrada.ancoraSeq >= entrada.cabecaSeq) return "EM_DIA";
  if (entrada.primeiroPendenteEm && entrada.agora.getTime() - entrada.primeiroPendenteEm.getTime() > LIMITE_ATRASO_ANCORA_MS) return "ATRASADA";
  return "PENDENTE";
}
