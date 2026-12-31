/**
 * Consultas da web às detecções. A RLS só devolve linhas a quem pode ver a timeline (ADMIN ou
 * leitor autorizado); a tela também confere antes, para mostrar a mensagem certa.
 */
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import { JANELA_DETECCOES_DIAS } from "@/lib/risco/score";

/** Detecções recentes das contas de uma pessoa (Pessoa 360). */
export function deteccoesRecentes(tx: TransacaoOrganizacao, contaIds: readonly string[], agora = new Date()) {
  return tx.deteccao.findMany({
    where: { contaId: { in: [...contaIds] }, ocorridaEm: { gte: new Date(agora.getTime() - JANELA_DETECCOES_DIAS * 86_400_000) } },
    orderBy: { ocorridaEm: "desc" },
    take: 20,
    include: { conector: { select: { nome: true } } },
  });
}
