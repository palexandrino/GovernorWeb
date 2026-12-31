/**
 * Erros que as funções e o trigger da revisão levantam de propósito (RAISE). Só estas mensagens
 * vão para a tela; qualquer outro erro vira "Erro interno" (sem detalhe do banco).
 */
const CONHECIDOS: readonly [RegExp, string, number][] = [
  [/nenhuma conta no escopo/, "Nenhuma conta neste escopo.", 400],
  [/escopo com mais de 5000 contas/, "Escopo com mais de 5000 contas: divida por conector.", 400],
  [/conector não encontrado/, "Conector não encontrado.", 400],
  [/prazo deve ficar entre agora e 180 dias/, "O prazo deve ficar entre amanhã e 180 dias.", 400],
  [/ninguém revisa o próprio acesso/, "Ninguém revisa o próprio acesso: peça a outro administrador.", 403],
  [/revisão encerrada/, "Revisão encerrada: as decisões são definitivas.", 409],
  [/revisão não encontrada ou já encerrada/, "Revisão não encontrada ou já encerrada.", 409],
  [/só ADMIN/, "Sem permissão.", 403],
  [/revisao_item_revogar_motivo/, "Para revogar, escreva o motivo (pelo menos 5 caracteres).", 400],
];

export function erroConhecidoRevisao(e: unknown): { mensagem: string; status: number } | null {
  const texto = e instanceof Error ? e.message : String(e);
  for (const [padrao, mensagem, status] of CONHECIDOS) if (padrao.test(texto)) return { mensagem, status };
  return null;
}
