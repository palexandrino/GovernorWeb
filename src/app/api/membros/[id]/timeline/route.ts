/** Concede ou retira de um LEITOR o acesso à timeline (ADMIN). ADMIN sempre tem acesso. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erro, erroInterno, exigirApi, lerCorpo } from "@/lib/api";

const esquema = z.object({ acesso: z.boolean() });

export async function PATCH(req: Request, { params }: RouteContext<"/api/membros/[id]/timeline">) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const operadorId = z.uuid().safeParse((await params).id);
  if (!operadorId.success) return erro("Membro não encontrado.", 404);
  const corpo = await lerCorpo(req, esquema);
  if (!corpo.ok) return corpo.resposta;

  try {
    const r = await comOrganizacao(acesso.sessao, async (tx) => {
      const alterados = await tx.membro.updateMany({
        where: { organizacaoId: acesso.sessao.organizacaoId, operadorId: operadorId.data, papel: "LEITOR" },
        data: { acessoTimeline: corpo.dados.acesso },
      });
      if (alterados.count === 0) return false;
      await registrarAuditoria(tx, {
        organizacaoId: acesso.sessao.organizacaoId,
        operadorId: acesso.sessao.operadorId,
        acao: "ACESSO_TIMELINE_ALTERADO",
        alvoTipo: "operador",
        alvoId: operadorId.data,
        detalhes: { acesso: corpo.dados.acesso },
      });
      return true;
    });
    if (!r) return erro("Leitor não encontrado nesta organização.", 404);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return erroInterno("PATCH /api/membros/:id/timeline", e);
  }
}
