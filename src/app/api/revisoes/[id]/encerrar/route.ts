/**
 * Encerra a revisão (ADMIN): as decisões ficam definitivas e o que ficou pendente vira "sem
 * decisão" (revisao_encerrar, no banco). Vai para a trilha de auditoria.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erro, erroInterno, exigirApi } from "@/lib/api";
import { erroConhecidoRevisao } from "@/lib/revisao/erros";

export async function POST(req: Request, { params }: RouteContext<"/api/revisoes/[id]/encerrar">) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return erro("Revisão não encontrada.", 404);

  try {
    const semDecisao = await comOrganizacao(acesso.sessao, async (tx) => {
      const [linha] = await tx.$queryRaw<{ n: number }[]>`SELECT revisao_encerrar(${id.data}::uuid) AS n`;
      const n = Number(linha?.n ?? 0);
      await registrarAuditoria(tx, {
        organizacaoId: acesso.sessao.organizacaoId,
        operadorId: acesso.sessao.operadorId,
        acao: "REVISAO_ENCERRADA",
        alvoTipo: "revisao_acesso",
        alvoId: id.data,
        detalhes: { semDecisao: n },
      });
      return n;
    });
    return NextResponse.json({ ok: true, semDecisao });
  } catch (e) {
    const conhecido = erroConhecidoRevisao(e);
    if (conhecido) return erro(conhecido.mensagem, conhecido.status);
    return erroInterno("POST /api/revisoes/:id/encerrar", e);
  }
}
