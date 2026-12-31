/**
 * Uma revisão de acesso: a foto de cada conta, a decisão e, para as revogações, se a coleta já
 * mostra o acesso fora. Qualquer membro vê; só ADMIN decide e encerra.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { detalheRevisao, FILTROS_ITEM } from "@/lib/revisao/consulta";
import { ROTULO_DECISAO, ROTULO_ESCOPO, type DecisaoRevisao, type EscopoRevisao } from "@/lib/revisao/regras";
import { Cabecalho, Cartao, Selo, SeloMfa, Vazio, data, dataHora } from "@/components/ui";
import DecisaoItem from "./DecisaoItem";
import EncerrarRevisao from "./EncerrarRevisao";

export const metadata: Metadata = { title: "Revisão de acesso · GovernorWeb" };

const MAPA_ESCOPO = new Map(Object.entries(ROTULO_ESCOPO) as [EscopoRevisao, string][]);
const MAPA_DECISAO = new Map(Object.entries(ROTULO_DECISAO) as [DecisaoRevisao, string][]);
const CLASSE_DECISAO = new Map([
  ["MANTER", "border-emerald-800 bg-emerald-950/40 text-emerald-200"],
  ["REVOGAR", "border-red-800 bg-red-950/40 text-red-200"],
  ["SEM_DECISAO", "border-amber-700 bg-amber-950/40 text-amber-200"],
]);
const filtroItens = z.enum(FILTROS_ITEM).default("TODOS").catch("TODOS");

export default async function Revisao(props: PageProps<"/revisoes/[id]">) {
  const sessao = await exigirSessao();
  const id = z.uuid().safeParse((await props.params).id);
  if (!id.success) notFound();
  const filtro = filtroItens.parse((await props.searchParams).itens);
  const d = await comOrganizacao(sessao, (tx) => detalheRevisao(tx, id.data, filtro, sessao.operadorId));
  if (!d) notFound();
  const { revisao } = d;
  const admin = sessao.papel === "ADMIN";
  const aberta = revisao.estado === "ABERTA";
  const pendentes = d.porDecisao.get("PENDENTE") ?? 0;
  const decididos = (d.porDecisao.get("MANTER") ?? 0) + (d.porDecisao.get("REVOGAR") ?? 0);

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <p className="text-xs text-slate-500"><Link href="/revisoes" className="hover:text-white">← Revisões de acesso</Link></p>
      <Cabecalho
        titulo={revisao.nome}
        descricao={`${MAPA_ESCOPO.get(revisao.escopo as EscopoRevisao) ?? revisao.escopo}${revisao.conectorNome ? ` (${revisao.conectorNome})` : ""} · aberta em ${dataHora(revisao.criadaEm)} por ${revisao.criador.nome} · ${
          aberta ? `prazo ${data(revisao.prazoEm)}` : `encerrada em ${dataHora(revisao.encerradaEm)} por ${revisao.encerrador?.nome ?? "—"}`
        }`}
        acao={
          <span className="flex flex-wrap items-center gap-2">
            <a href={`/api/revisoes/${revisao.id}/exportar`} className="rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-300 hover:border-slate-500">Exportar CSV</a>
            {admin && aberta ? <EncerrarRevisao id={revisao.id} pendentes={pendentes} /> : null}
          </span>
        }
      />

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="mr-2 tabular-nums text-slate-400">{decididos}/{d.total} decididas</span>
        {FILTROS_ITEM.map((f) => {
          const n = f === "TODOS" ? d.total : (d.porDecisao.get(f) ?? 0);
          if (f === "SEM_DECISAO" && n === 0) return null;
          return (
            <Link key={f} href={f === "TODOS" ? `/revisoes/${revisao.id}` : `/revisoes/${revisao.id}?itens=${f}`} className={`rounded-md border px-2 py-1 ${filtro === f ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>
              {f === "TODOS" ? "Todos" : MAPA_DECISAO.get(f)} <span className="tabular-nums text-slate-500">{n}</span>
            </Link>
          );
        })}
      </div>

      {d.itens.length < (filtro === "TODOS" ? d.total : (d.porDecisao.get(filtro) ?? 0)) ? (
        <p className="text-xs text-amber-300">Mostrando {d.itens.length} itens. Use os filtros ou exporte o CSV para ver todos.</p>
      ) : null}
      <Cartao>
        {d.itens.length === 0 ? (
          <Vazio>Nenhum item com este filtro.</Vazio>
        ) : (
          <ul className="-my-2 divide-y divide-slate-800">
            {d.itens.map((i) => (
              <li key={i.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-slate-100">
                    {i.pessoaId ? <Link href={`/pessoas/${i.pessoaId}`} className="hover:underline">{i.contaLogin}</Link> : i.contaLogin}
                    {i.contaNome && i.contaNome !== i.contaLogin ? <span className="text-slate-400"> · {i.contaNome}</span> : null}
                  </p>
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                    <span>{i.conectorNome}</span>
                    <span>· {i.tipoConta === "CONVIDADO" ? "Convidado" : i.tipoConta === "USUARIO" ? "Usuário" : i.tipoConta}</span>
                    {i.habilitada === false ? <span className="text-amber-300">· desabilitada</span> : null}
                    <span>· último login {i.ultimoLoginEm ? data(i.ultimoLoginEm) : "nunca registrado"}</span>
                    <SeloMfa registrado={i.mfaRegistrado} resistente={null} />
                  </p>
                  {i.papeis.length ? (
                    <p className="mt-1 flex flex-wrap gap-1">
                      {i.papeis.map((p) => (
                        <Selo key={`${p.id}|${p.escopo}|${p.atribuicao}`}>
                          {p.papel}
                          {p.atribuicao === "ELEGIVEL" ? " (elegível)" : ""}
                          {p.escopo !== "/" ? ` · ${p.escopo}` : ""}
                        </Selo>
                      ))}
                    </p>
                  ) : null}
                  {i.decisao !== "PENDENTE" && i.decisao !== "SEM_DECISAO" ? (
                    <p className="mt-1 text-xs text-slate-500">
                      {MAPA_DECISAO.get(i.decisao as DecisaoRevisao)} por {i.decisor?.nome ?? "—"} em {dataHora(i.decididaEm)}
                      {i.justificativa ? <span className="text-slate-400">: “{i.justificativa}”</span> : null}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="flex flex-wrap justify-end gap-1">
                    {i.decisao !== "PENDENTE" ? <Selo classe={CLASSE_DECISAO.get(i.decisao)}>{MAPA_DECISAO.get(i.decisao as DecisaoRevisao) ?? i.decisao}</Selo> : null}
                    {i.situacao === "APLICADA" ? (
                      <Selo classe="border-emerald-800 bg-emerald-950/40 text-emerald-200" titulo="A coleta mais recente já não mostra o acesso revogado.">Revogação aplicada</Selo>
                    ) : i.situacao === "INDETERMINADA" ? (
                      <Selo titulo="A conta não tem mais coleta (o conector foi removido): não dá para conferir.">Sem coleta da conta</Selo>
                    ) : i.situacao === "PENDENTE" ? (
                      <Selo classe="border-amber-700 bg-amber-950/40 text-amber-200" titulo="A coleta mais recente ainda mostra o acesso. A revogação é feita pelo processo do cliente, fora do GovernorWeb.">Acesso ainda existe</Selo>
                    ) : null}
                  </span>
                  {admin && aberta && i.propria ? (
                    <span className="text-xs text-slate-500" title="Segregação de funções: o banco recusa a decisão sobre o próprio acesso.">Seu acesso: outro administrador decide</span>
                  ) : admin && aberta ? (
                    <DecisaoItem revisaoId={revisao.id} itemId={i.id} decisao={i.decisao} />
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Cartao>
      <p className="text-xs text-slate-500">
        A foto de cada conta é de quando a revisão foi aberta e não muda depois: é a evidência. Revogar é recomendação: quem executa é o dono do sistema; a coleta seguinte mostra se o acesso saiu. Ninguém revisa o próprio acesso.
      </p>
    </main>
  );
}
