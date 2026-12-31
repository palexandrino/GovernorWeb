/**
 * Exportação da revisão de acesso em CSV (evidência para auditoria). Qualquer membro (o LEITOR é o
 * auditor). Protegida contra injeção de fórmula e registrada na trilha de auditoria.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { sessaoParaApi } from "@/lib/sessao";
import { erro, erroInterno } from "@/lib/api";
import { paraCsv } from "@/lib/exportar";
import { itensParaExportar } from "@/lib/revisao/consulta";
import { lerPapeisFoto, ROTULO_DECISAO, ROTULO_ESCOPO, type DecisaoRevisao, type EscopoRevisao } from "@/lib/revisao/regras";

const MAPA_DECISAO = new Map(Object.entries(ROTULO_DECISAO) as [DecisaoRevisao, string][]);
const MAPA_ESCOPO = new Map(Object.entries(ROTULO_ESCOPO) as [EscopoRevisao, string][]);
const simNao = (v: boolean | null) => (v === null ? "desconhecido" : v ? "sim" : "não");

export async function GET(req: Request, { params }: RouteContext<"/api/revisoes/[id]/exportar">) {
  // GET com efeito (auditoria e download): só a partir do próprio site.
  if (req.headers.get("sec-fetch-site") !== "same-origin") return erro("Origem não permitida.", 403);
  const sessao = await sessaoParaApi("LEITOR");
  if (!sessao) return erro("Sem permissão.", 403);
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return erro("Revisão não encontrada.", 404);

  try {
    const r = await comOrganizacao(sessao, async (tx) => {
      const revisao = await tx.revisaoAcesso.findUnique({ where: { id: id.data }, select: { id: true, nome: true, escopo: true, estado: true, conectorNome: true, criadaEm: true, encerradaEm: true } });
      if (!revisao) return null;
      const itens = await itensParaExportar(tx, revisao.id);
      await registrarAuditoria(tx, {
        organizacaoId: sessao.organizacaoId,
        operadorId: sessao.operadorId,
        acao: "EXPORTACAO_GERADA",
        alvoTipo: "revisao_acesso",
        alvoId: revisao.id,
        detalhes: { formato: "csv", itens: itens.length, estado: revisao.estado },
      });
      return { revisao, itens };
    });
    if (!r) return erro("Revisão não encontrada.", 404);

    const { revisao } = r;
    const escopo = `${MAPA_ESCOPO.get(revisao.escopo as EscopoRevisao) ?? revisao.escopo}${revisao.conectorNome ? ` (${revisao.conectorNome})` : ""}`;
    const csv = paraCsv(
      ["revisao", "escopo", "estado_revisao", "aberta_em", "encerrada_em", "fonte", "conta", "nome", "tipo", "habilitada", "mfa", "ultimo_login", "roles_privilegiadas", "decisao", "decidida_por", "decidida_em", "justificativa"],
      r.itens.map((i) => [
        revisao.nome,
        escopo,
        revisao.estado,
        revisao.criadaEm,
        revisao.encerradaEm,
        i.conectorNome,
        i.contaLogin,
        i.contaNome,
        i.tipoConta,
        simNao(i.habilitada),
        simNao(i.mfaRegistrado),
        i.ultimoLoginEm,
        lerPapeisFoto(i.papeis).map((p) => `${p.papel} (${p.atribuicao === "ELEGIVEL" ? "elegível" : "ativa"}, ${p.escopo})`).join("; "),
        MAPA_DECISAO.get(i.decisao as DecisaoRevisao) ?? i.decisao,
        i.decisor ? `${i.decisor.nome} <${i.decisor.email}>` : null,
        i.decididaEm,
        i.justificativa,
      ]),
    );
    const nomeArquivo = `revisao-acesso-${revisao.criadaEm.toISOString().slice(0, 10)}-${revisao.id.slice(0, 8)}.csv`;
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${nomeArquivo}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    return erroInterno("GET /api/revisoes/:id/exportar", e);
  }
}
