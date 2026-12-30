/** Retenção da timeline em dias (ADMIN). LGPD: guardar o mínimo necessário. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erroInterno, exigirApi, lerCorpo } from "@/lib/api";

const esquema = z.object({ dias: z.number().int().min(7, "Mínimo de 7 dias.").max(3650, "Máximo de 3650 dias.") });

export async function PATCH(req: Request) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const corpo = await lerCorpo(req, esquema);
  if (!corpo.ok) return corpo.resposta;
  try {
    await comOrganizacao(acesso.sessao, async (tx) => {
      const antes = await tx.organizacao.findUnique({ where: { id: acesso.sessao.organizacaoId }, select: { retencaoEventosDias: true } });
      await tx.organizacao.update({ where: { id: acesso.sessao.organizacaoId }, data: { retencaoEventosDias: corpo.dados.dias } });
      await registrarAuditoria(tx, {
        organizacaoId: acesso.sessao.organizacaoId,
        operadorId: acesso.sessao.operadorId,
        acao: "RETENCAO_ALTERADA",
        detalhes: { de: antes?.retencaoEventosDias ?? null, para: corpo.dados.dias },
      });
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return erroInterno("PATCH /api/organizacao/retencao", e);
  }
}
