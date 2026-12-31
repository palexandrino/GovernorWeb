/**
 * Revisões de acesso (M5): campanhas abertas e encerradas, com o andamento de cada uma.
 * Qualquer membro vê (o LEITOR é o auditor); só ADMIN abre.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { listarRevisoes } from "@/lib/revisao/consulta";
import { ESCOPOS, ROTULO_ESCOPO, type EscopoRevisao } from "@/lib/revisao/regras";
import { Cabecalho, Cartao, Selo, Vazio, data } from "@/components/ui";
import NovaRevisao from "./NovaRevisao";

export const metadata: Metadata = { title: "Revisões de acesso · GovernorWeb" };

const MAPA_ESCOPO = new Map(Object.entries(ROTULO_ESCOPO) as [EscopoRevisao, string][]);

export default async function Revisoes() {
  const sessao = await exigirSessao();
  const admin = sessao.papel === "ADMIN";
  const { revisoes, conectores } = await comOrganizacao(sessao, async (tx) => ({
    revisoes: await listarRevisoes(tx),
    conectores: admin ? await tx.conector.findMany({ orderBy: { nome: "asc" }, select: { id: true, nome: true } }) : [],
  }));

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Cabecalho
        titulo="Revisões de acesso"
        descricao="Campanhas para confirmar quem continua com acesso: contas privilegiadas, convidados, um conector inteiro ou contas sem uso. A decisão fica registrada como evidência (ISO 27001 A.5.18, PCI DSS 7.2.4) e a revogação é conferida nas coletas seguintes."
        acao={admin ? <NovaRevisao escopos={ESCOPOS.map((e) => ({ valor: e, rotulo: MAPA_ESCOPO.get(e) ?? e }))} conectores={conectores} /> : undefined}
      />

      <Cartao>
        {revisoes.length === 0 ? (
          <Vazio>Nenhuma revisão ainda. {admin ? "Abra a primeira em Nova revisão: comece pelas contas privilegiadas." : "Um administrador abre as campanhas."}</Vazio>
        ) : (
          <ul className="-my-2 divide-y divide-slate-800">
            {revisoes.map((r) => {
              const decididos = r.manter + r.revogar;
              const pct = r.total ? Math.round((decididos / r.total) * 100) : 0;
              const atrasada = r.prazoVencido;
              return (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <Link href={`/revisoes/${r.id}`} className="text-sm text-slate-100 hover:underline">{r.nome}</Link>
                    <p className="text-xs text-slate-500">
                      {MAPA_ESCOPO.get(r.escopo as EscopoRevisao) ?? r.escopo}
                      {r.conectorNome ? ` (${r.conectorNome})` : ""} · aberta em {data(r.criadaEm)} por {r.criador.nome} ·{" "}
                      {r.estado === "ABERTA" ? `prazo ${data(r.prazoEm)}` : `encerrada em ${data(r.encerradaEm)}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <span className="tabular-nums text-slate-400">
                      {decididos}/{r.total} decididas ({pct}%) · {r.revogar} revogar
                    </span>
                    {r.estado === "ENCERRADA" ? (
                      <Selo>Encerrada</Selo>
                    ) : atrasada ? (
                      <Selo classe="border-amber-700 bg-amber-950/40 text-amber-200">Prazo vencido</Selo>
                    ) : (
                      <Selo classe="border-sky-800 bg-sky-950/40 text-sky-200">Aberta</Selo>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Cartao>
    </main>
  );
}
