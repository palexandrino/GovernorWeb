/**
 * Remoção de conector (ADMIN). Apaga as contas, grupos, roles e eventos coletados
 * desta fonte. Pessoas continuam existindo (podem ter contas em outras fontes).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erro, erroInterno, exigirApi } from "@/lib/api";

export async function DELETE(req: Request, { params }: RouteContext<"/api/conectores/[id]">) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return erro("Conector não encontrado.", 404);

  try {
    const removido = await comOrganizacao(acesso.sessao, async (tx) => {
      const atual = await tx.conector.findUnique({ where: { id: id.data }, select: { nome: true, tipo: true } });
      if (!atual) return null;
      // Eventos não têm chave estrangeira (tabela particionada): saem por uma função do
      // banco que confere ADMIN e a organização (a aplicação não tem DELETE em evento).
      await tx.$queryRaw`SELECT evento_apagar_do_conector(${id.data}::uuid)`;
      await tx.conector.delete({ where: { id: id.data } });
      await registrarAuditoria(tx, {
        organizacaoId: acesso.sessao.organizacaoId,
        operadorId: acesso.sessao.operadorId,
        acao: "CONECTOR_REMOVIDO",
        alvoTipo: "conector",
        alvoId: id.data,
        detalhes: { tipo: atual.tipo, nome: atual.nome },
      });
      return atual;
    }, { timeoutMs: 120_000 });
    if (!removido) return erro("Conector não encontrado.", 404);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return erroInterno("DELETE /api/conectores/:id", e);
  }
}
