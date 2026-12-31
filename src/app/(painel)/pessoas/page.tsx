import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { Cabecalho, Cartao, Selo, SeloMfa, Vazio, data, ROTULO_CONECTOR } from "@/components/ui";
import { SeloRisco } from "@/components/risco";
import { calcularRiscos } from "@/lib/risco/calcular";
import { RISCO_ZERO } from "@/lib/risco/score";

export const metadata: Metadata = { title: "Pessoas · GovernorWeb" };

const POR_PAGINA = 50;
const filtros = z.object({
  q: z.string().trim().max(100).optional().catch(undefined),
  situacao: z.enum(["ATIVA", "INATIVA", "DESLIGADA", "DESCONHECIDA"]).optional().catch(undefined),
  privilegiadas: z.literal("1").optional().catch(undefined),
  pagina: z.coerce.number().int().min(1).max(1000).default(1).catch(1),
  ordem: z.enum(["nome", "risco"]).default("nome").catch("nome"),
});

const COR_SITUACAO: Record<string, string> = {
  ATIVA: "border-emerald-800/70 bg-emerald-950/60 text-emerald-300",
  INATIVA: "border-slate-700 bg-slate-800/60 text-slate-400",
  DESLIGADA: "border-red-800/70 bg-red-950/60 text-red-300",
};
const MAPA_SITUACAO = new Map(Object.entries(COR_SITUACAO));

export default async function Pessoas(props: PageProps<"/pessoas">) {
  const sessao = await exigirSessao();
  const f = filtros.parse(await props.searchParams);

  const onde = {
    ...(f.situacao ? { situacao: f.situacao } : {}),
    ...(f.q ? { OR: [{ nomeExibicao: { contains: f.q, mode: "insensitive" as const } }, { emailPrincipal: { contains: f.q.toLowerCase() } }, { matricula: f.q }] } : {}),
    ...(f.privilegiadas ? { contas: { some: { removidaEm: null, papeis: { some: { privilegiado: true, atribuicao: "ATIVA" } } } } } : {}),
  };

  const selecao = {
    id: true,
    nomeExibicao: true,
    emailPrincipal: true,
    situacao: true,
    contas: {
      where: { removidaEm: null },
      select: { habilitada: true, mfaRegistrado: true, mfaResistentePhishing: true, ultimoLoginEm: true, conector: { select: { tipo: true } }, papeis: { where: { privilegiado: true, atribuicao: "ATIVA" }, select: { papelNome: true } } },
    },
    _count: { select: { constatacoes: { where: { resolvidaEm: null } } } },
  } as const;

  const { total, pessoas, riscos } = await comOrganizacao(sessao, async (tx) => {
    const total = await tx.pessoa.count({ where: onde });
    if (f.ordem === "risco") {
      // Primeiro quem tem algum fator de risco (do maior score para o menor, desempate pelo nome),
      // depois as pessoas de risco zero em ordem alfabética, paginadas no banco.
      const riscos = await calcularRiscos(tx);
      const comRisco = await tx.pessoa.findMany({ where: { AND: [onde, { id: { in: [...riscos.keys()] } }] }, select: { id: true, nomeExibicao: true }, orderBy: { nomeExibicao: "asc" } });
      const ordenadas = comRisco.map((p) => p.id).sort((a, b) => (riscos.get(b)?.score ?? 0) - (riscos.get(a)?.score ?? 0));
      const inicio = (f.pagina - 1) * POR_PAGINA;
      const daLista = ordenadas.slice(inicio, inicio + POR_PAGINA);
      const faltam = POR_PAGINA - daLista.length;
      const semRisco = faltam > 0
        ? await tx.pessoa.findMany({ where: { AND: [onde, { id: { notIn: ordenadas } }] }, orderBy: { nomeExibicao: "asc" }, skip: Math.max(0, inicio - ordenadas.length), take: faltam, select: { id: true } })
        : [];
      const pagina = [...daLista, ...semRisco.map((p) => p.id)];
      const detalhes = await tx.pessoa.findMany({ where: { id: { in: pagina } }, select: selecao });
      const porId = new Map(detalhes.map((p) => [p.id, p]));
      return { total, pessoas: pagina.flatMap((id) => porId.get(id) ?? []), riscos };
    }
    const pessoas = await tx.pessoa.findMany({ where: onde, orderBy: { nomeExibicao: "asc" }, skip: (f.pagina - 1) * POR_PAGINA, take: POR_PAGINA, select: selecao });
    return { total, pessoas, riscos: await calcularRiscos(tx, pessoas.map((p) => p.id)) };
  });
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const link = (pagina: number) => {
    const p = new URLSearchParams();
    if (f.q) p.set("q", f.q);
    if (f.situacao) p.set("situacao", f.situacao);
    if (f.privilegiadas) p.set("privilegiadas", "1");
    if (f.ordem === "risco") p.set("ordem", "risco");
    p.set("pagina", String(pagina));
    return `/pessoas?${p.toString()}`;
  };

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Cabecalho titulo="Pessoas" descricao="Cada pessoa reúne as contas dela em todas as fontes, unidas pela matrícula ou pelo e-mail." />

      <form className="flex flex-wrap items-center gap-2" role="search">
        <input name="q" defaultValue={f.q} placeholder="Nome, e-mail ou matrícula" aria-label="Buscar pessoa" className="w-64 rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-marca-500 focus:outline-none" />
        <select name="situacao" defaultValue={f.situacao ?? ""} aria-label="Situação" className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-300">
          <option value="">Todas as situações</option>
          <option value="ATIVA">Ativas</option>
          <option value="INATIVA">Inativas</option>
          <option value="DESLIGADA">Desligadas</option>
        </select>
        <label className="flex items-center gap-2 text-sm text-slate-300">
          <input type="checkbox" name="privilegiadas" value="1" defaultChecked={!!f.privilegiadas} /> Só com role privilegiada
        </label>
        <select name="ordem" defaultValue={f.ordem} aria-label="Ordenar" className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-300">
          <option value="nome">Ordenar por nome</option>
          <option value="risco">Maior risco primeiro</option>
        </select>
        <button className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:border-marca-500">Filtrar</button>
        <span className="ml-auto text-xs text-slate-500">{total} pessoa(s)</span>
      </form>

      <Cartao>
        {pessoas.length === 0 ? (
          <Vazio>Nenhuma pessoa encontrada. As pessoas aparecem depois da primeira coleta.</Vazio>
        ) : (
          <div className="-m-5 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-left text-xs uppercase tracking-wider text-slate-500">
                  <th className="px-5 py-3">Pessoa</th>
                  <th className="px-5 py-3">Contas</th>
                  <th className="px-5 py-3 hidden md:table-cell">MFA</th>
                  <th className="px-5 py-3 hidden lg:table-cell">Último login</th>
                  <th className="px-5 py-3">Constatações</th>
                  <th className="px-5 py-3">Risco</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {pessoas.map((p) => {
                  const privilegios = [...new Set(p.contas.flatMap((c) => c.papeis.map((r) => r.papelNome)))];
                  const semMfa = p.contas.find((c) => c.habilitada && c.mfaRegistrado === false);
                  const pior = semMfa ?? p.contas.find((c) => c.mfaRegistrado && !c.mfaResistentePhishing) ?? p.contas[0];
                  const ultimo = p.contas.map((c) => c.ultimoLoginEm).filter(Boolean).sort().at(-1);
                  return (
                    <tr key={p.id} className="hover:bg-slate-800/30">
                      <td className="px-5 py-3">
                        <Link href={`/pessoas/${p.id}`} className="font-medium text-white hover:underline">{p.nomeExibicao}</Link>
                        <p className="text-xs text-slate-500">{p.emailPrincipal ?? "sem e-mail"}</p>
                        <div className="mt-1 flex flex-wrap gap-1">
                          <Selo classe={MAPA_SITUACAO.get(p.situacao)}>{p.situacao}</Selo>
                          {privilegios.slice(0, 2).map((r) => <Selo key={r} classe="border-violet-800/70 bg-violet-950/60 text-violet-300">{r}</Selo>)}
                        </div>
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-300">
                        {[...new Set(p.contas.map((c) => ROTULO_CONECTOR[c.conector.tipo] ?? c.conector.tipo))].join(" · ") || "—"}
                        <p className="text-slate-500">{p.contas.filter((c) => c.habilitada).length} de {p.contas.length} habilitadas</p>
                      </td>
                      <td className="px-5 py-3 hidden md:table-cell">{pior ? <SeloMfa registrado={pior.mfaRegistrado} resistente={pior.mfaResistentePhishing} /> : "—"}</td>
                      <td className="px-5 py-3 hidden lg:table-cell text-xs text-slate-400">{data(ultimo ?? null)}</td>
                      <td className="px-5 py-3">{p._count.constatacoes ? <Selo classe="border-orange-800/70 bg-orange-950/60 text-orange-300">{p._count.constatacoes}</Selo> : <span className="text-xs text-slate-600">0</span>}</td>
                      <td className="px-5 py-3"><SeloRisco risco={riscos.get(p.id) ?? RISCO_ZERO} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Cartao>

      {paginas > 1 ? (
        <nav aria-label="Paginação" className="flex items-center justify-center gap-3 text-sm">
          {f.pagina > 1 ? <Link href={link(f.pagina - 1)} className="text-marca-400 hover:underline">← Anterior</Link> : null}
          <span className="text-slate-500">Página {f.pagina} de {paginas}</span>
          {f.pagina < paginas ? <Link href={link(f.pagina + 1)} className="text-marca-400 hover:underline">Próxima →</Link> : null}
        </nav>
      ) : null}
    </main>
  );
}
