/** DELETE /api/organizacao/tokens/[id] — revoga o token (definitivo). ADMIN com MFA. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erro, erroInterno, exigirApi } from "@/lib/api";
import { ehRecusaDeAutorizacao } from "@/lib/db/erros";

export async function DELETE(req: Request, ctx: RouteContext<"/api/organizacao/tokens/[id]">) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const id = z.uuid().safeParse((await ctx.params).id);
  if (!id.success) return erro("Token não encontrado.", 404);
  const { sessao } = acesso;
  try {
    const revogado = await comOrganizacao(sessao, async (tx) => {
      const token = await tx.tokenApi.findFirst({ where: { id: id.data, revogadoEm: null }, select: { id: true, prefixo: true } });
      if (!token) return null;
      // revogado_em é preenchido pelo banco (trigger), com o horário do servidor.
      await tx.tokenApi.update({ where: { id: token.id }, data: { revogadoEm: new Date(), revogadoPor: sessao.operadorId }, select: { id: true } });
      await registrarAuditoria(tx, {
        organizacaoId: sessao.organizacaoId,
        operadorId: sessao.operadorId,
        acao: "TOKEN_API_REVOGADO",
        alvoTipo: "TOKEN_API",
        alvoId: token.id,
        detalhes: { prefixo: token.prefixo },
      });
      return token;
    });
    if (!revogado) return erro("Token não encontrado.", 404);
    return NextResponse.json({ ok: true });
  } catch (e) {
    // Revogação simultânea: o trigger recusa a segunda (GW403); para quem pediu, o token já não existe ativo.
    if (ehRecusaDeAutorizacao(e)) return erro("Token não encontrado.", 404);
    return erroInterno("DELETE /api/organizacao/tokens/[id]", e);
  }
}
