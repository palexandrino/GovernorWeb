/**
 * Decisão sobre um item da revisão (ADMIN): manter ou revogar (revogar exige motivo). O banco só
 * aceita com a campanha aberta, em nome do operador da sessão e fora do próprio acesso, e carimba a
 * data. Revogar é recomendação: nada é escrito no tenant. Cada decisão vai para a trilha.
 */
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erro, erroInterno, exigirApi, lerCorpo } from "@/lib/api";
import { erroConhecidoRevisao } from "@/lib/revisao/erros";

const esquema = z
  .object({
    decisao: z.enum(["MANTER", "REVOGAR"]),
    justificativa: z.string().trim().max(500).optional(),
  })
  .refine((d) => d.decisao !== "REVOGAR" || (d.justificativa?.length ?? 0) >= 5, { message: "Para revogar, escreva o motivo (pelo menos 5 caracteres)." });

export async function POST(req: Request, { params }: RouteContext<"/api/revisoes/[id]/itens/[itemId]">) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const p = await params;
  const revisaoId = z.uuid().safeParse(p.id);
  const itemId = z.uuid().safeParse(p.itemId);
  if (!revisaoId.success || !itemId.success) return erro("Item não encontrado.", 404);
  const corpo = await lerCorpo(req, esquema);
  if (!corpo.ok) return corpo.resposta;
  const justificativa = corpo.dados.justificativa ? corpo.dados.justificativa : null;

  try {
    const r = await comOrganizacao(acesso.sessao, async (tx) => {
      const atual = await tx.revisaoItem.findFirst({ where: { id: itemId.data, revisaoId: revisaoId.data }, select: { id: true, decisao: true } });
      if (!atual) return "nao-encontrado" as const;
      // Papel trocado no meio da sessão: a RLS recusa a linha e vira 403, não erro interno.
      const u = await tx.revisaoItem.updateMany({ where: { id: atual.id }, data: { decisao: corpo.dados.decisao, justificativa, decididaPor: acesso.sessao.operadorId } });
      if (u.count === 0) return "sem-permissao" as const;
      await registrarAuditoria(tx, {
        organizacaoId: acesso.sessao.organizacaoId,
        operadorId: acesso.sessao.operadorId,
        acao: "REVISAO_DECIDIDA",
        alvoTipo: "revisao_item",
        alvoId: atual.id,
        // A justificativa pode citar a pessoa: na trilha fica só o hash, que permite conferir depois
        // que o texto no banco não foi trocado.
        detalhes: {
          revisaoId: revisaoId.data,
          de: atual.decisao,
          para: corpo.dados.decisao,
          comJustificativa: justificativa !== null,
          justificativaSha256: justificativa !== null ? createHash("sha256").update(justificativa, "utf8").digest("hex") : null,
        },
      });
      return "ok" as const;
    });
    if (r === "nao-encontrado") return erro("Item não encontrado.", 404);
    if (r === "sem-permissao") return erro("Sem permissão.", 403);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const conhecido = erroConhecidoRevisao(e);
    if (conhecido) return erro(conhecido.mensagem, conhecido.status);
    return erroInterno("POST /api/revisoes/:id/itens/:itemId", e);
  }
}
