import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { REGRAS } from "@/lib/postura/regras";
import { Cabecalho, Cartao, SeloSeveridade, Vazio, data } from "@/components/ui";

export const metadata: Metadata = { title: "Postura · GovernorWeb" };

const MAPA_REGRAS = new Map(Object.entries(REGRAS));
const filtros = z.object({
  regra: z.string().regex(/^[A-Z_]{3,60}$/).optional().catch(undefined),
  resolvidas: z.literal("1").optional().catch(undefined),
});
const ORDEM: Record<string, number> = { CRITICA: 0, ALTA: 1, MEDIA: 2, BAIXA: 3 };
const MAPA_ORDEM = new Map(Object.entries(ORDEM));

export default async function Postura(props: PageProps<"/postura">) {
  const sessao = await exigirSessao();
  const f = filtros.parse(await props.searchParams);
  const constatacoes = await comOrganizacao(sessao, (tx) =>
    tx.constatacao.findMany({
      where: { ...(f.resolvidas ? { resolvidaEm: { not: null } } : { resolvidaEm: null }), ...(f.regra ? { regra: f.regra } : {}) },
      orderBy: { primeiraVezEm: "asc" },
      take: 500,
      include: { conector: { select: { nome: true } } },
    }),
  );
  constatacoes.sort((a, b) => (MAPA_ORDEM.get(a.severidade) ?? 9) - (MAPA_ORDEM.get(b.severidade) ?? 9));

  const porRegra = new Map<string, typeof constatacoes>();
  for (const k of constatacoes) porRegra.set(k.regra, [...(porRegra.get(k.regra) ?? []), k]);

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Cabecalho
        titulo="Postura de identidade"
        descricao="Recalculada a cada coleta. Uma constatação some sozinha quando o problema é corrigido na fonte e fica no histórico como resolvida."
        acao={
          <div className="flex gap-2 text-xs">
            <Link href="/postura" className={`rounded-md border px-3 py-1.5 ${!f.resolvidas ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>Abertas</Link>
            <Link href="/postura?resolvidas=1" className={`rounded-md border px-3 py-1.5 ${f.resolvidas ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>Resolvidas</Link>
          </div>
        }
      />

      {porRegra.size === 0 ? (
        <Cartao><Vazio>{f.resolvidas ? "Nenhuma constatação resolvida ainda." : "Nenhuma constatação aberta."}</Vazio></Cartao>
      ) : (
        [...porRegra.entries()].map(([regra, itens]) => {
          const info = MAPA_REGRAS.get(regra);
          return (
            <Cartao key={regra} titulo={<span>{info?.titulo ?? regra} <span className="ml-1 text-xs font-normal text-slate-500">({itens.length})</span></span>} acao={<span className="text-[11px] text-slate-500">{info?.referencia}</span>}>
              {info ? <p className="mb-3 text-xs text-slate-400"><span className="font-semibold text-slate-300">Recomendação:</span> {info.recomendacao}</p> : null}
              <ul className="divide-y divide-slate-800">
                {itens.map((k) => (
                  <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                    <div>
                      {k.pessoaId ? <Link href={`/pessoas/${k.pessoaId}`} className="text-slate-100 hover:underline">{k.titulo}</Link> : <span className="text-slate-100">{k.titulo}</span>}
                      <p className="text-xs text-slate-500">
                        {k.conector?.nome ? `${k.conector.nome} · ` : ""}desde {data(k.primeiraVezEm)}
                        {k.resolvidaEm ? ` · resolvida em ${data(k.resolvidaEm)}` : ""}
                      </p>
                    </div>
                    <SeloSeveridade valor={k.severidade} />
                  </li>
                ))}
              </ul>
            </Cartao>
          );
        })
      )}
    </main>
  );
}
