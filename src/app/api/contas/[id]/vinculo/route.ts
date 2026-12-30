/**
 * Vínculo manual de conta a pessoa (ADMIN). O vínculo fica fixado: a unificação
 * automática não o desfaz. `pessoaId: null` desvincula (e também fixa).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erro, erroInterno, exigirApi, lerCorpo } from "@/lib/api";

const esquema = z.object({ pessoaId: z.uuid().nullable() });

export async function POST(req: Request, { params }: RouteContext<"/api/contas/[id]/vinculo">) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return erro("Conta não encontrada.", 404);
  const corpo = await lerCorpo(req, esquema);
  if (!corpo.ok) return corpo.resposta;

  try {
    const r = await comOrganizacao(acesso.sessao, async (tx) => {
      const conta = await tx.conta.findUnique({ where: { id: id.data }, select: { id: true, pessoaId: true } });
      if (!conta) return "conta";
      if (corpo.dados.pessoaId && !(await tx.pessoa.findUnique({ where: { id: corpo.dados.pessoaId }, select: { id: true } }))) return "pessoa";
      await tx.conta.update({ where: { id: conta.id }, data: { pessoaId: corpo.dados.pessoaId, pessoaFixada: true } });
      await registrarAuditoria(tx, {
        organizacaoId: acesso.sessao.organizacaoId,
        operadorId: acesso.sessao.operadorId,
        acao: "PESSOA_VINCULADA",
        alvoTipo: "conta",
        alvoId: conta.id,
        detalhes: { de: conta.pessoaId, para: corpo.dados.pessoaId },
      });
      return "ok";
    });
    if (r === "conta") return erro("Conta não encontrada.", 404);
    if (r === "pessoa") return erro("Pessoa não encontrada.", 404);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return erroInterno("POST /api/contas/:id/vinculo", e);
  }
}
