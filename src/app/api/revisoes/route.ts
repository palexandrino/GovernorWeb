/**
 * Abre uma revisão de acesso (ADMIN). O banco cria a campanha e congela a foto das contas do escopo
 * (revisao_abrir): a web não monta nem insere os itens. Vai para a trilha de auditoria.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erro, erroInterno, exigirApi, lerCorpo } from "@/lib/api";
import { ESCOPOS } from "@/lib/revisao/regras";
import { erroConhecidoRevisao } from "@/lib/revisao/erros";

const esquema = z
  .object({
    nome: z.string().trim().min(3, "Dê um nome com pelo menos 3 caracteres.").max(120),
    escopo: z.enum(ESCOPOS),
    conectorId: z.uuid().optional(),
    prazoDias: z.number().int().min(1).max(180),
  })
  .refine((d) => d.escopo !== "CONECTOR" || d.conectorId, { message: "Escolha o conector." });

export async function POST(req: Request) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const corpo = await lerCorpo(req, esquema);
  if (!corpo.ok) return corpo.resposta;
  const { nome, escopo, conectorId, prazoDias } = corpo.dados;
  const prazo = new Date(Date.now() + prazoDias * 86_400_000);

  try {
    const r = await comOrganizacao(
      acesso.sessao,
      async (tx) => {
        const [linha] = await tx.$queryRaw<{ id: string }[]>`SELECT revisao_abrir(${nome}, ${escopo}, ${escopo === "CONECTOR" ? conectorId : null}::uuid, ${prazo}) AS id`;
        const id = linha?.id;
        if (!id) throw new Error("revisão sem id");
        const itens = await tx.revisaoItem.count({ where: { revisaoId: id } });
        await registrarAuditoria(tx, {
          organizacaoId: acesso.sessao.organizacaoId,
          operadorId: acesso.sessao.operadorId,
          acao: "REVISAO_ABERTA",
          alvoTipo: "revisao_acesso",
          alvoId: id,
          detalhes: { escopo, itens, prazoDias },
        });
        return { id, itens };
      },
      { timeoutMs: 30_000 },
    );
    return NextResponse.json(r, { status: 201 });
  } catch (e) {
    const conhecido = erroConhecidoRevisao(e);
    if (conhecido) return erro(conhecido.mensagem, conhecido.status);
    return erroInterno("POST /api/revisoes", e);
  }
}
