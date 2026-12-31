/**
 * Conector (ADMIN).
 *  - PATCH: coleta automática a cada 1, 6, 12 ou 24 horas, ou manual (`agendamentoHoras: null`).
 *    As coletas agendadas saem em nome de quem agendou, enquanto ele for ADMIN da organização.
 *  - DELETE: apaga as contas, grupos, roles e eventos coletados desta fonte. Pessoas continuam
 *    existindo (podem ter contas em outras fontes).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erro, erroInterno, exigirApi, lerCorpo } from "@/lib/api";
import { consumir } from "@/lib/rate-limit";

const esquemaAgendamento = z.object({
  agendamentoHoras: z.union([z.literal(1), z.literal(6), z.literal(12), z.literal(24), z.null()], { error: "Intervalo inválido: use 1, 6, 12 ou 24 horas, ou manual." }),
}).strict();

export async function PATCH(req: Request, { params }: RouteContext<"/api/conectores/[id]">) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return erro("Conector não encontrado.", 404);
  const corpo = await lerCorpo(req, esquemaAgendamento);
  if (!corpo.ok) return corpo.resposta;
  const horas = corpo.dados.agendamentoHoras;
  if (!consumir(`agendamento:${acesso.sessao.operadorId}`, 20, 10 * 60_000).permitido) return erro("Muitas alterações seguidas. Aguarde alguns minutos.", 429);

  try {
    const r = await comOrganizacao(acesso.sessao, async (tx) => {
      const atual = await tx.conector.findUnique({ where: { id: id.data }, select: { agendamentoHoras: true, agendadoPor: true } });
      if (!atual) return null;
      await tx.conector.update({
        where: { id: id.data },
        data: horas === null
          ? { agendamentoHoras: null, agendadoPor: null, agendadoEm: null }
          : { agendamentoHoras: horas, agendadoPor: acesso.sessao.operadorId, agendadoEm: new Date() },
      });
      await registrarAuditoria(tx, {
        organizacaoId: acesso.sessao.organizacaoId,
        operadorId: acesso.sessao.operadorId,
        acao: "CONECTOR_AGENDAMENTO_ALTERADO",
        alvoTipo: "conector",
        alvoId: id.data,
        // agendadoPorAnterior: quando outro ADMIN assume um agendamento (mesmo intervalo), fica de quem.
        detalhes: { antes: atual.agendamentoHoras, depois: horas, agendadoPorAnterior: atual.agendadoPor },
      });
      return { agendamentoHoras: horas };
    });
    if (!r) return erro("Conector não encontrado.", 404);
    return NextResponse.json(r);
  } catch (e) {
    return erroInterno("PATCH /api/conectores/:id", e);
  }
}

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
