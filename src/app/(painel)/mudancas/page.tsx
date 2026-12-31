/**
 * Mudanças entre coletas (drift, M8): o que mudou na identidade de uma coleta para a outra.
 * Postura de identidade, como as constatações: qualquer membro da organização vê.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { ROTULO_MUDANCA, SEVERIDADE_MUDANCA, TIPOS_MUDANCA, type TipoMudanca } from "@/lib/drift/calcular";
import { contarMudancasPorTipo, listarMudancas, PERIODOS_DIAS } from "@/lib/drift/consulta";
import { Cabecalho, Cartao, Selo, SeloSeveridade, Vazio, dataHora } from "@/components/ui";
import { DetalhesMudanca } from "@/components/risco";

export const metadata: Metadata = { title: "Mudanças · GovernorWeb" };

const LIMITE = 200;
const filtros = z.object({
  dias: z.coerce.number().int().refine((d) => (PERIODOS_DIAS as readonly number[]).includes(d)).default(30).catch(30),
  tipo: z.enum(TIPOS_MUDANCA as [TipoMudanca, ...TipoMudanca[]]).optional().catch(undefined),
});
const MAPA_ROTULO = new Map(Object.entries(ROTULO_MUDANCA) as [TipoMudanca, string][]);
const MAPA_SEVERIDADE = new Map(Object.entries(SEVERIDADE_MUDANCA) as [TipoMudanca, string][]);

export default async function Mudancas(props: PageProps<"/mudancas">) {
  const sessao = await exigirSessao();
  const f = filtros.parse(await props.searchParams);
  const { mudancas, contagem } = await comOrganizacao(sessao, async (tx) => ({
    mudancas: await listarMudancas(tx, { dias: f.dias, tipo: f.tipo }, LIMITE),
    contagem: new Map((await contarMudancasPorTipo(tx, f.dias)).map((c) => [c.tipo, c._count._all])),
  }));
  const link = (extra: { dias?: number; tipo?: string | undefined }) => {
    const p = new URLSearchParams();
    const v = { dias: f.dias, tipo: f.tipo as string | undefined, ...extra };
    if (v.dias !== 30) p.set("dias", String(v.dias));
    if (v.tipo) p.set("tipo", v.tipo);
    const s = p.toString();
    return `/mudancas${s ? `?${s}` : ""}`;
  };

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Cabecalho
        titulo="Mudanças"
        descricao="O que mudou na identidade entre uma coleta e a seguinte: role privilegiada concedida ou removida, MFA removido, conta reativada ou criada e credencial nova em aplicativo. Pega mudanças mesmo quando a fonte não tem log de auditoria."
      />

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {PERIODOS_DIAS.map((d) => (
          <Link key={d} href={link({ dias: d })} className={`rounded-md border px-3 py-1.5 ${f.dias === d ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>Últimos {d} dias</Link>
        ))}
        <span className="mx-1 self-stretch border-l border-slate-700" />
        <Link href={link({ tipo: undefined })} className={`rounded-md border px-2 py-1 ${!f.tipo ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>Todos os tipos</Link>
        {TIPOS_MUDANCA.map((t) => (
          <Link key={t} href={link({ tipo: t })} className={`rounded-md border px-2 py-1 ${f.tipo === t ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>
            {MAPA_ROTULO.get(t)} <span className="tabular-nums text-slate-500">{contagem.get(t) ?? 0}</span>
          </Link>
        ))}
      </div>

      <Cartao>
        {mudancas.length === 0 ? (
          <Vazio>Nenhuma mudança neste período. A primeira coleta de cada conector é a linha de base; a partir da segunda, o que mudar aparece aqui.</Vazio>
        ) : (
          <ul className="-my-2 divide-y divide-slate-800">
            {mudancas.map((m) => (
              <li key={m.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-slate-100">
                    {m.conta?.pessoaId ? <Link href={`/pessoas/${m.conta.pessoaId}`} className="hover:underline">{m.titulo}</Link> : m.aplicativo ? <Link href="/aplicativos" className="hover:underline">{m.titulo}</Link> : m.titulo}
                  </p>
                  <p className="text-xs text-slate-500">
                    {dataHora(m.detectadaEm)} · {m.conector.nome}
                    {m.conta?.pessoa ? ` · ${m.conta.pessoa.nomeExibicao}` : ""}
                  </p>
                  <DetalhesMudanca detalhes={m.detalhes} />
                </div>
                <span className="flex gap-1">
                  <Selo>{MAPA_ROTULO.get(m.tipo as TipoMudanca) ?? m.tipo}</Selo>
                  <SeloSeveridade valor={MAPA_SEVERIDADE.get(m.tipo as TipoMudanca) ?? m.severidade} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </Cartao>
      {mudancas.length === LIMITE ? <p className="text-center text-xs text-slate-500">Mostrando as {LIMITE} mais recentes. Use os filtros para refinar.</p> : null}
    </main>
  );
}
