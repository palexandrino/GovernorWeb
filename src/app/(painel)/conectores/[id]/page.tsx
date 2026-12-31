import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { Cabecalho, Cartao, Selo, SeloLacuna, dataHora, ROTULO_CONECTOR } from "@/components/ui";
import { avaliarLacuna } from "@/lib/coleta/operacao";
import ListaColetas from "../ListaColetas";
import AcoesConector from "../AcoesConector";

export const metadata: Metadata = { title: "Histórico do conector · GovernorWeb" };

const POR_PAGINA = 50;

/** Histórico completo de coletas e testes de um conector (issue #37). */
export default async function HistoricoConector({ params, searchParams }: PageProps<"/conectores/[id]">) {
  const sessao = await exigirSessao();
  const admin = sessao.papel === "ADMIN";
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const pagina = Math.max(1, Math.min(1000, Number((await searchParams).pagina) || 1));

  const dados = await comOrganizacao(sessao, async (tx) => {
    const conector = await tx.conector.findUnique({ where: { id: id.data }, select: { id: true, nome: true, tipo: true, estado: true, identificadorExterno: true, criadoEm: true, ultimaColetaEm: true } });
    if (!conector) return null;
    const [coletas, total, ultima, porEstado] = await Promise.all([
      tx.coleta.findMany({
        where: { conectorId: conector.id },
        orderBy: { criadaEm: "desc" },
        skip: (pagina - 1) * POR_PAGINA,
        take: POR_PAGINA,
        select: { id: true, estado: true, modo: true, origem: true, criadaEm: true, concluidaEm: true, erro: true, resumo: true },
      }),
      tx.coleta.count({ where: { conectorId: conector.id } }),
      tx.coleta.findFirst({ where: { conectorId: conector.id, estado: "CONCLUIDA", modo: "COMPLETA" }, orderBy: { concluidaEm: "desc" }, select: { concluidaEm: true } }),
      tx.coleta.groupBy({ by: ["estado"], where: { conectorId: conector.id, modo: "COMPLETA" }, _count: true }),
    ]);
    return { conector, coletas, total, ultima, porEstado };
  });
  if (!dados) notFound();

  const { conector } = dados;
  const lacuna = avaliarLacuna(conector.tipo, dados.ultima?.concluidaEm ?? null, conector.criadoEm, new Date());
  const contagem = new Map(dados.porEstado.map((g) => [g.estado, g._count]));
  const paginas = Math.max(1, Math.ceil(dados.total / POR_PAGINA));

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Link href="/conectores" className="text-xs text-marca-400 hover:underline">← Conectores</Link>
      <Cabecalho
        titulo={conector.nome}
        descricao={`${ROTULO_CONECTOR[conector.tipo] ?? conector.tipo} · ${conector.identificadorExterno} · última coleta ${dataHora(conector.ultimaColetaEm)}`}
        acao={admin ? <AcoesConector id={conector.id} nome={conector.nome} /> : null}
      />

      <div className="grid gap-4 sm:grid-cols-4">
        <Cartao titulo="Situação">
          <div className="flex flex-wrap gap-1.5"><Selo>{conector.estado}</Selo><SeloLacuna nivel={lacuna.nivel} mensagem={lacuna.mensagem} /></div>
          <p className="mt-2 text-xs text-slate-400">{lacuna.mensagem}</p>
        </Cartao>
        <Cartao titulo="Coletas concluídas"><p className="text-3xl font-bold text-white">{contagem.get("CONCLUIDA") ?? 0}</p></Cartao>
        <Cartao titulo="Coletas com falha"><p className="text-3xl font-bold text-white">{contagem.get("FALHOU") ?? 0}</p></Cartao>
        <Cartao titulo="Na fila ou rodando"><p className="text-3xl font-bold text-white">{(contagem.get("PENDENTE") ?? 0) + (contagem.get("EXECUTANDO") ?? 0)}</p></Cartao>
      </div>

      <Cartao titulo={`Histórico (${dados.total})`}>
        <ListaColetas coletas={dados.coletas} admin={admin} />
        {paginas > 1 ? (
          <nav className="mt-4 flex items-center justify-between text-xs text-slate-400" aria-label="Paginação">
            {pagina > 1 ? <Link href={`/conectores/${conector.id}?pagina=${pagina - 1}`} className="text-marca-400 hover:underline">← Mais recentes</Link> : <span />}
            <span>Página {pagina} de {paginas}</span>
            {pagina < paginas ? <Link href={`/conectores/${conector.id}?pagina=${pagina + 1}`} className="text-marca-400 hover:underline">Mais antigas →</Link> : <span />}
          </nav>
        ) : null}
      </Cartao>
    </main>
  );
}
