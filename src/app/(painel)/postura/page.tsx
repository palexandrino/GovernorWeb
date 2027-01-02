import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { REGRAS } from "@/lib/postura/regras";
import { avaliarTenants, REGRAS_TENANT } from "@/lib/postura/tenant";
import type { ConfiguracaoTenant } from "@/lib/coleta/tipos";
import { Cabecalho, Cartao, ROTULO_CONECTOR, Selo, SeloSeveridade, Vazio, data, dataHora } from "@/components/ui";

export const metadata: Metadata = { title: "Postura · GovernorWeb" };

const MAPA_REGRAS = new Map<string, { titulo: string; referencia: string; recomendacao: string }>([...Object.entries(REGRAS), ...Object.entries(REGRAS_TENANT)]);
const filtros = z.object({
  regra: z.string().regex(/^[A-Z0-9_]{3,60}$/).optional().catch(undefined),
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

  // M7: situação de cada regra SCuBA por tenant, calculada do retrato mais recente (a mesma função do coletor).
  const retratos = await comOrganizacao(sessao, (tx) =>
    tx.configuracaoTenant.findMany({ orderBy: { coletadaEm: "desc" }, select: { conectorId: true, fonte: true, dados: true, coletadaEm: true, conector: { select: { nome: true, tipo: true } } } }),
  );
  const situacaoTenant = retratos.map((t) => {
    const r = avaliarTenants([{ conectorId: t.conectorId, dados: t.dados as unknown as ConfiguracaoTenant }]);
    const regras = Object.entries(REGRAS_TENANT)
      .filter(([, info]) => info.fonte === t.fonte)
      .map(([regra, info]) => {
        const achadas = r.constatacoes.filter((k) => k.regra === regra);
        const pior = achadas.map((k) => k.severidade).sort((a, b) => (MAPA_ORDEM.get(a) ?? 9) - (MAPA_ORDEM.get(b) ?? 9))[0] ?? null;
        const naoAvaliada = r.naoAvaliadas.some((n) => n.regra === regra);
        return { regra, info, situacao: naoAvaliada ? ("NAO_AVALIADA" as const) : pior ? ("NAO_CONFORME" as const) : ("CONFORME" as const), severidade: pior };
      });
    return { ...t, regras, conformes: regras.filter((x) => x.situacao === "CONFORME").length, avaliadas: regras.filter((x) => x.situacao !== "NAO_AVALIADA").length };
  });

  const porRegra = new Map<string, typeof constatacoes>();
  for (const k of constatacoes) porRegra.set(k.regra, [...(porRegra.get(k.regra) ?? []), k]);

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Cabecalho
        titulo="Postura de identidade e de configuração"
        descricao="Recalculada a cada coleta. Uma constatação some sozinha quando o problema é corrigido na fonte e fica no histórico como resolvida. A configuração dos tenants segue os baselines CISA SCuBA."
        acao={
          <div className="flex gap-2 text-xs">
            <Link href="/postura" className={`rounded-md border px-3 py-1.5 ${!f.resolvidas ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>Abertas</Link>
            <Link href="/postura?resolvidas=1" className={`rounded-md border px-3 py-1.5 ${f.resolvidas ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>Resolvidas</Link>
          </div>
        }
      />

      {situacaoTenant.length > 0 && !f.resolvidas && !f.regra && (
        <section className="grid gap-4 md:grid-cols-2">
          {situacaoTenant.map((t) => (
            <Cartao
              key={t.conectorId}
              titulo={<span>{t.conector.nome} <span className="ml-1 text-xs font-normal text-slate-500">{ROTULO_CONECTOR[t.conector.tipo] ?? t.conector.tipo}</span></span>}
              acao={<span className="text-[11px] text-slate-500">retrato de {dataHora(t.coletadaEm)}</span>}
            >
              <p className="mb-2 text-xs text-slate-400">
                <span className="text-lg font-semibold text-white">{t.conformes}</span> de {t.avaliadas} regras SCuBA conformes
                {t.avaliadas < t.regras.length && <span className="text-amber-300"> · {t.regras.length - t.avaliadas} não avaliada(s) por falta de permissão ou licença</span>}
              </p>
              <ul className="space-y-1 text-xs">
                {t.regras.map((x) => (
                  <li key={x.regra} className="flex items-center justify-between gap-2">
                    <Link href={`/postura?regra=${x.regra}`} className="text-slate-300 hover:underline">{x.info.titulo}</Link>
                    {x.situacao === "CONFORME" ? <Selo classe="border-emerald-800 bg-emerald-950/40 text-emerald-300">conforme</Selo> : x.situacao === "NAO_AVALIADA" ? <Selo titulo="Parte da configuração não lida: falta permissão ou licença">não avaliada</Selo> : <SeloSeveridade valor={x.severidade!} />}
                  </li>
                ))}
              </ul>
            </Cartao>
          ))}
        </section>
      )}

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
                      {k.pessoaId === null && k.contaId === null && REGRAS_TENANT[k.regra as keyof typeof REGRAS_TENANT] ? (
                        <p className="text-xs text-slate-400">
                          {Object.entries((k.detalhes ?? {}) as Record<string, unknown>).filter(([c, v]) => c !== "referencia" && v !== null && v !== "").map(([c, v]) => `${c}: ${String(v)}`).join(" · ")}
                        </p>
                      ) : null}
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
