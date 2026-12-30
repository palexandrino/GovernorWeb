/**
 * Exportação da timeline de uma pessoa (CSV ou JSON). Exige a permissão de timeline
 * (a RLS também filtra) e registra a exportação no log de auditoria (LGPD).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { sessaoParaApi } from "@/lib/sessao";
import { erro, erroInterno } from "@/lib/api";
import { paraCsv } from "@/lib/exportar";
import { lerFiltroTimeline, resumoFiltro, whereTimeline } from "@/lib/identidade/filtro-timeline";

const LIMITE = 10_000;

export async function GET(req: Request, { params }: RouteContext<"/api/pessoas/[id]/timeline">) {
  // GET com efeito (auditoria e download de dado pessoal): só a partir do próprio site.
  // Navegadores modernos sempre enviam Sec-Fetch-Site; sem ele (ou cross-site), recusa.
  if (req.headers.get("sec-fetch-site") !== "same-origin") return erro("Origem não permitida.", 403);
  const sessao = await sessaoParaApi("LEITOR");
  if (!sessao) return erro("Sem permissão.", 403);
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return erro("Pessoa não encontrada.", 404);
  const consulta = new URL(req.url).searchParams;
  const formato = consulta.get("formato") === "json" ? "json" : "csv";
  // Mesmos filtros da tela (sem cursor: a exportação traz até LIMITE eventos a partir do mais recente).
  const filtro = { ...lerFiltroTimeline(consulta), antes: undefined };

  try {
    const r = await comOrganizacao(sessao, async (tx) => {
      const membro = await tx.membro.findUnique({
        where: { organizacaoId_operadorId: { organizacaoId: sessao.organizacaoId, operadorId: sessao.operadorId } },
        select: { papel: true, acessoTimeline: true },
      });
      if (membro?.papel !== "ADMIN" && !membro?.acessoTimeline) return "sem-acesso" as const;
      const pessoa = await tx.pessoa.findUnique({ where: { id: id.data }, select: { id: true, nomeExibicao: true, contas: { select: { id: true, login: true, conectorId: true } } } });
      if (!pessoa) return null;
      const login = new Map(pessoa.contas.map((c) => [c.id, c.login]));
      const eventos = await tx.evento.findMany({ where: whereTimeline(filtro, pessoa.contas), orderBy: [{ ocorridoEm: "desc" }, { id: "desc" }], take: LIMITE });
      await registrarAuditoria(tx, {
        organizacaoId: sessao.organizacaoId,
        operadorId: sessao.operadorId,
        acao: "EXPORTACAO_GERADA",
        alvoTipo: "pessoa",
        alvoId: pessoa.id,
        detalhes: { formato, eventos: eventos.length, ...resumoFiltro(filtro) },
      });
      return { eventos, login };
    });
    if (r === "sem-acesso") return erro("Sem acesso à timeline.", 403);
    if (!r) return erro("Pessoa não encontrada.", 404);

    const linhas = r.eventos.map((e) => ({
      ocorridoEm: e.ocorridoEm.toISOString(),
      fonte: e.fonte,
      classeOcsf: e.classeUid,
      atividade: e.atividade,
      resultado: e.resultado,
      conta: e.contaId ? (r.login.get(e.contaId) ?? null) : null,
      ip: e.ip,
      pais: e.pais,
      cidade: e.cidade,
      aplicativo: e.aplicativo,
      alvo: e.alvo,
    }));
    const nome = `timeline-${id.data.slice(0, 8)}.${formato}`;
    const cabecalhos = { "Content-Disposition": `attachment; filename="${nome}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (formato === "json") return NextResponse.json(linhas, { headers: cabecalhos });
    const csv = paraCsv(
      ["ocorridoEm", "fonte", "classeOcsf", "atividade", "resultado", "conta", "ip", "pais", "cidade", "aplicativo", "alvo"],
      linhas.map((l) => [l.ocorridoEm, l.fonte, l.classeOcsf, l.atividade, l.resultado, l.conta, l.ip, l.pais, l.cidade, l.aplicativo, l.alvo]),
    );
    return new NextResponse(csv, { headers: { ...cabecalhos, "Content-Type": "text/csv; charset=utf-8" } });
  } catch (e) {
    return erroInterno("GET /api/pessoas/:id/timeline", e);
  }
}
