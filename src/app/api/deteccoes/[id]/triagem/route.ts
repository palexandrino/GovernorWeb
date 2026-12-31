/**
 * Triagem de uma detecção (ADMIN): reconhecer, marcar como falso positivo ou reabrir.
 * O banco só aceita a triagem em nome do operador da sessão, carimba a data e não deixa a web
 * mexer em nada além das colunas de triagem. Cada decisão vai para a trilha de auditoria.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erro, erroInterno, exigirApi, lerCorpo } from "@/lib/api";

const esquema = z.object({
  estado: z.enum(["ABERTA", "RECONHECIDA", "FALSO_POSITIVO"]),
  nota: z.string().trim().max(500).optional(),
});

export async function POST(req: Request, { params }: RouteContext<"/api/deteccoes/[id]/triagem">) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return erro("Detecção não encontrada.", 404);
  const corpo = await lerCorpo(req, esquema);
  if (!corpo.ok) return corpo.resposta;

  try {
    const r = await comOrganizacao(acesso.sessao, async (tx) => {
      const atual = await tx.deteccao.findUnique({ where: { id: id.data }, select: { id: true, regra: true, estado: true } });
      if (!atual) return "nao-encontrada" as const;
      const nota = corpo.dados.nota ? corpo.dados.nota : null;
      // Se o papel mudou no meio da sessão, a RLS do banco recusa a linha: vira 403, não erro interno.
      const r = await tx.deteccao.updateMany({ where: { id: atual.id }, data: { estado: corpo.dados.estado, triadaPor: acesso.sessao.operadorId, notaTriagem: nota } });
      if (r.count === 0) return "sem-permissao" as const;
      await registrarAuditoria(tx, {
        organizacaoId: acesso.sessao.organizacaoId,
        operadorId: acesso.sessao.operadorId,
        acao: "DETECCAO_TRIADA",
        alvoTipo: "deteccao",
        alvoId: atual.id,
        // A nota pode citar a pessoa: na trilha fica só se houve nota.
        detalhes: { regra: atual.regra, de: atual.estado, para: corpo.dados.estado, comNota: nota !== null },
      });
      return "ok" as const;
    });
    if (r === "nao-encontrada") return erro("Detecção não encontrada.", 404);
    if (r === "sem-permissao") return erro("Sem permissão.", 403);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return erroInterno("POST /api/deteccoes/:id/triagem", e);
  }
}
