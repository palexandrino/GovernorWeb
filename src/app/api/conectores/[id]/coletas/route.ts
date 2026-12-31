/**
 * Coloca uma coleta na fila (ADMIN). O processo coletor executa.
 * Corpo opcional: `{ "modo": "TESTE" }` só valida token e consentimento, sem gravar dados.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { consumir } from "@/lib/rate-limit";
import { erro, erroInterno, exigirApi, lerCorpo } from "@/lib/api";

const esquema = z.object({ modo: z.enum(["COMPLETA", "TESTE"]).default("COMPLETA") });

export async function POST(req: Request, { params }: RouteContext<"/api/conectores/[id]/coletas">) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return erro("Conector não encontrado.", 404);
  const corpo = await lerCorpo(req, esquema);
  if (!corpo.ok) return corpo.resposta;
  if (!consumir(`coleta:${acesso.sessao.operadorId}`, 10, 10 * 60_000).permitido) return erro("Muitas coletas seguidas. Aguarde alguns minutos.", 429);

  try {
    const coleta = await comOrganizacao(acesso.sessao, async (tx) => {
      const conector = await tx.conector.findUnique({ where: { id: id.data }, select: { id: true, estado: true } });
      if (!conector) return null;
      const criada = await tx.coleta.create({
        data: { organizacaoId: acesso.sessao.organizacaoId, conectorId: conector.id, solicitadaPor: acesso.sessao.operadorId, modo: corpo.dados.modo, origem: "MANUAL" },
        select: { id: true },
      });
      await registrarAuditoria(tx, {
        organizacaoId: acesso.sessao.organizacaoId,
        operadorId: acesso.sessao.operadorId,
        acao: "COLETA_SOLICITADA",
        alvoTipo: "conector",
        alvoId: conector.id,
        detalhes: { modo: corpo.dados.modo },
      });
      return criada;
    });
    if (!coleta) return erro("Conector não encontrado.", 404);
    return NextResponse.json({ id: coleta.id }, { status: 201 });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") return erro("Já existe uma coleta na fila ou em execução para este conector.", 409);
    return erroInterno("POST /api/conectores/:id/coletas", e);
  }
}
