/**
 * Pessoa 360: quem é, a que tem acesso em todas as fontes e o que fez.
 * A timeline só aparece para ADMIN ou LEITOR com permissão (a RLS também filtra),
 * e cada consulta fica registrada no log de auditoria (LGPD).
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { REGRAS } from "@/lib/postura/regras";
import { Cartao, Selo, SeloMfa, SeloSeveridade, Vazio, data, dataHora, ROTULO_CONECTOR } from "@/components/ui";
import DesvincularConta from "./DesvincularConta";
import TabelaDispositivos from "@/components/TabelaDispositivos";
import { cursorDe, lerFiltroTimeline, paramsDoFiltro, resumoFiltro, whereTimeline } from "@/lib/identidade/filtro-timeline";
import { calcularRiscos } from "@/lib/risco/calcular";
import { JANELA_DETECCOES_DIAS, RISCO_ZERO } from "@/lib/risco/score";
import { MAPA_REGRAS_DETECCAO } from "@/lib/deteccao/regras";
import { deteccoesRecentes } from "@/lib/deteccao/consulta";
import { mudancasDaPessoa } from "@/lib/drift/consulta";
import { ROTULO_MUDANCA, type TipoMudanca } from "@/lib/drift/calcular";
import { DetalhesMudanca, Evidencia, PainelRisco, SeloEstadoDeteccao } from "@/components/risco";

export const metadata: Metadata = { title: "Pessoa · GovernorWeb" };

const POR_PAGINA = 100;
const ROTULO_FONTE: Record<string, string> = { ENTRA_LOGIN: "Login Entra", ENTRA_AUDITORIA: "Auditoria Entra", GOOGLE_LOGIN: "Login Google", GOOGLE_ADMIN: "Console Google", DEVOPS_AUDITORIA: "Auditoria DevOps" };
const MAPA_FONTE = new Map(Object.entries(ROTULO_FONTE));
const MAPA_REGRAS = new Map(Object.entries(REGRAS));

const MAPA_ROTULO_MUDANCA = new Map(Object.entries(ROTULO_MUDANCA) as [TipoMudanca, string][]);

export default async function Pessoa360(props: PageProps<"/pessoas/[id]">) {
  const sessao = await exigirSessao();
  const id = z.uuid().safeParse((await props.params).id);
  if (!id.success) notFound();
  const f = lerFiltroTimeline(await props.searchParams);
  const admin = sessao.papel === "ADMIN";

  const dados = await comOrganizacao(sessao, async (tx) => {
    const pessoa = await tx.pessoa.findUnique({
      where: { id: id.data },
      include: {
        contas: {
          orderBy: [{ removidaEm: "asc" }, { conector: { tipo: "asc" } }],
          include: {
            conector: { select: { nome: true, tipo: true } },
            papeis: { orderBy: [{ privilegiado: "desc" }, { papelNome: "asc" }] },
            licencas: true,
            grupos: { include: { grupo: { select: { nome: true, tipo: true } } } },
            dispositivos: { include: { dispositivo: { include: { conector: { select: { nome: true } } } } } },
          },
        },
        constatacoes: { where: { resolvidaEm: null }, orderBy: { severidade: "asc" } },
      },
    });
    if (!pessoa) return null;

    const membro = await tx.membro.findUnique({ where: { organizacaoId_operadorId: { organizacaoId: sessao.organizacaoId, operadorId: sessao.operadorId } }, select: { papel: true, acessoTimeline: true } });
    const podeTimeline = membro?.papel === "ADMIN" || membro?.acessoTimeline === true;
    const risco = (await calcularRiscos(tx, [pessoa.id])).get(pessoa.id) ?? RISCO_ZERO;
    let eventos: Awaited<ReturnType<typeof tx.evento.findMany>> = [];
    // Detecções: mesma regra de acesso da timeline (a RLS devolve vazio para quem não pode).
    const deteccoes = podeTimeline && pessoa.contas.length ? await deteccoesRecentes(tx, pessoa.contas.map((c) => c.id)) : [];
    // Mudanças (drift) são postura: aparecem para qualquer membro.
    const mudancas = pessoa.contas.length ? await mudancasDaPessoa(tx, pessoa.contas.map((c) => c.id)) : [];
    if (podeTimeline && pessoa.contas.length) {
      eventos = await tx.evento.findMany({
        where: whereTimeline(f, pessoa.contas),
        orderBy: [{ ocorridoEm: "desc" }, { id: "desc" }],
        take: POR_PAGINA,
      });
      await registrarAuditoria(tx, {
        organizacaoId: sessao.organizacaoId,
        operadorId: sessao.operadorId,
        acao: "TIMELINE_CONSULTADA",
        alvoTipo: "pessoa",
        alvoId: pessoa.id,
        detalhes: { eventos: eventos.length, deteccoes: deteccoes.length, ...resumoFiltro(f), pagina: f.antes ? "seguinte" : "primeira" },
      });
    }
    return { pessoa, podeTimeline, eventos, risco, deteccoes, mudancas };
  });
  if (!dados) notFound();
  const { pessoa, podeTimeline, eventos, risco, deteccoes, mudancas } = dados;

  const ativas = pessoa.contas.filter((c) => !c.removidaEm);
  const papeis = ativas.flatMap((c) => c.papeis.map((p) => ({ ...p, fonte: c.conector.nome })));
  const grupos = ativas.flatMap((c) => c.grupos.map((g) => ({ nome: g.grupo.nome, fonte: c.conector.nome })));
  // Um device pode estar ligado a mais de uma conta da mesma pessoa (Entra e Intune, por exemplo).
  const dispositivos = [
    ...new Map(ativas.flatMap((c) => c.dispositivos.map((v) => [v.dispositivo.id, { ...v.dispositivo, conectorNome: v.dispositivo.conector.nome }] as const))).values(),
  ];
  const licencas = ativas.flatMap((c) => c.licencas.map((l) => ({ nome: l.skuNome, habilitada: c.habilitada, fonte: c.conector.nome })));
  const filtroLink = (extra: Parameters<typeof paramsDoFiltro>[1]) => {
    const s = paramsDoFiltro(f, extra).toString();
    return `/pessoas/${pessoa.id}${s ? `?${s}` : ""}#timeline`;
  };
  const consultaExportacao = paramsDoFiltro(f).toString();
  const ultimo = eventos.at(-1);
  const proximaPagina = eventos.length === POR_PAGINA && ultimo ? `/pessoas/${pessoa.id}?${new URLSearchParams([...paramsDoFiltro(f), ["antes", cursorDe(ultimo)]]).toString()}#timeline` : null;
  const temFiltroAvancado = Boolean(f.ip || f.pais || f.aplicativo || f.de || f.ate || f.papel !== "ator");

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <div>
        <Link href="/pessoas" className="text-xs text-slate-500 hover:text-marca-400">← Pessoas</Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-white">{pessoa.nomeExibicao}</h1>
            <p className="mt-1 text-sm text-slate-400">
              {pessoa.emailPrincipal ?? "sem e-mail"}
              {pessoa.matricula ? ` · matrícula ${pessoa.matricula}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Selo>{pessoa.situacao}</Selo>
            <Selo>{ativas.length} {ativas.length === 1 ? "conta" : "contas"}</Selo>
            {papeis.some((p) => p.privilegiado && p.atribuicao === "ATIVA") ? <Selo classe="border-violet-800/70 bg-violet-950/60 text-violet-300">Privilegiada</Selo> : null}
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Cartao titulo="Risco" acao={<span className="text-[11px] text-slate-500">privilégio + exposição + detecções</span>}>
          <PainelRisco risco={risco} />
        </Cartao>
        <Cartao titulo={`Detecções (${JANELA_DETECCOES_DIAS} dias)`} className="lg:col-span-2" acao={podeTimeline ? <Link href="/deteccoes" className="text-[11px] text-slate-500 hover:text-marca-400">Todas →</Link> : undefined}>
          {!podeTimeline ? (
            <Vazio>O detalhe das detecções é dado de atividade (LGPD): só administradores ou leitores com acesso à timeline o veem. A contagem já entra no score.</Vazio>
          ) : deteccoes.length === 0 ? (
            <Vazio>Nenhuma detecção nos últimos {JANELA_DETECCOES_DIAS} dias.</Vazio>
          ) : (
            <ul className="space-y-2">
              {deteccoes.map((d) => (
                <li key={d.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-slate-800 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-slate-100">{d.titulo}</p>
                    <p className="text-xs text-slate-500">{dataHora(d.ocorridaEm)} · {d.conector.nome} · MITRE {MAPA_REGRAS_DETECCAO.get(d.regra)?.mitre.id ?? "—"}</p>
                    <Evidencia detalhes={d.detalhes} />
                  </div>
                  <span className="flex gap-1">
                    <SeloSeveridade valor={d.severidade} />
                    <SeloEstadoDeteccao estado={d.estado} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Cartao>
      </div>

      {mudancas.length ? (
        <Cartao titulo="Mudanças (90 dias)" acao={<Link href="/mudancas?dias=90" className="text-[11px] text-slate-500 hover:text-marca-400">Todas →</Link>}>
          <ul className="space-y-2">
            {mudancas.map((m) => (
              <li key={m.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-slate-800 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-slate-100">{m.titulo}</p>
                  <p className="text-xs text-slate-500">{dataHora(m.detectadaEm)} · {m.conector.nome}</p>
                  <DetalhesMudanca detalhes={m.detalhes} />
                </div>
                <span className="flex gap-1">
                  <Selo>{MAPA_ROTULO_MUDANCA.get(m.tipo as TipoMudanca) ?? m.tipo}</Selo>
                  <SeloSeveridade valor={m.severidade} />
                </span>
              </li>
            ))}
          </ul>
        </Cartao>
      ) : null}

      {pessoa.constatacoes.length ? (
        <Cartao titulo="Constatações abertas">
          <ul className="space-y-2">
            {pessoa.constatacoes.map((k) => (
              <li key={k.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-slate-800 p-3">
                <div>
                  <p className="text-sm text-slate-100">{k.titulo}</p>
                  <p className="text-xs text-slate-500">{MAPA_REGRAS.get(k.regra)?.recomendacao}</p>
                </div>
                <SeloSeveridade valor={k.severidade} />
              </li>
            ))}
          </ul>
        </Cartao>
      ) : null}

      <Cartao titulo="Contas em todas as fontes">
        <div className="-m-5 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-800 text-left text-xs uppercase tracking-wider text-slate-500">
                <th className="px-5 py-3">Fonte</th>
                <th className="px-5 py-3">Conta</th>
                <th className="px-5 py-3">Situação</th>
                <th className="px-5 py-3">MFA</th>
                <th className="px-5 py-3 hidden md:table-cell">Último login</th>
                {admin ? <th className="px-5 py-3" /> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {pessoa.contas.map((c) => (
                <tr key={c.id} className={c.removidaEm ? "opacity-50" : ""}>
                  <td className="px-5 py-3 text-xs text-slate-300">{c.conector.nome}<p className="text-slate-500">{ROTULO_CONECTOR[c.conector.tipo]}</p></td>
                  <td className="px-5 py-3">
                    <p className="text-slate-100">{c.login ?? c.nomeExibicao}</p>
                    <p className="text-xs text-slate-500">{[c.tipo === "CONVIDADO" ? "Convidado" : null, c.cargo, c.departamento].filter(Boolean).join(" · ")}</p>
                  </td>
                  <td className="px-5 py-3">
                    {c.removidaEm ? <Selo>Removida da fonte</Selo> : c.habilitada ? <Selo classe="border-emerald-800/70 bg-emerald-950/60 text-emerald-300">Habilitada</Selo> : <Selo classe="border-red-800/70 bg-red-950/60 text-red-300">Desabilitada</Selo>}
                  </td>
                  <td className="px-5 py-3">
                    <SeloMfa registrado={c.mfaRegistrado} resistente={c.mfaResistentePhishing} />
                    {c.mfaMetodos.length ? <p className="mt-1 text-[11px] text-slate-500">{c.mfaMetodos.join(", ")}</p> : null}
                  </td>
                  <td className="px-5 py-3 hidden md:table-cell text-xs text-slate-400">{data(c.ultimoLoginEm)}</td>
                  {admin ? <td className="px-5 py-3 text-right"><DesvincularConta contaId={c.id} /></td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Cartao>

      <div className="grid gap-6 lg:grid-cols-3">
        <Cartao titulo="Roles administrativas" className="lg:col-span-2">
          {papeis.length === 0 ? (
            <Vazio>Nenhuma role administrativa.</Vazio>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {papeis.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-200">{p.papelNome} <span className="text-xs text-slate-500">· {p.fonte}{p.escopo !== "/" ? ` · ${p.escopo}` : ""}</span></span>
                  <span className="flex gap-1">
                    {p.privilegiado ? <Selo classe="border-violet-800/70 bg-violet-950/60 text-violet-300">Privilegiada</Selo> : null}
                    <Selo titulo={p.terminaEm ? `até ${data(p.terminaEm)}` : undefined}>{p.atribuicao === "ATIVA" ? "Ativa" : "Elegível (PIM)"}</Selo>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Cartao>
        <Cartao titulo="Licenças">
          {licencas.length === 0 ? (
            <Vazio>Nenhuma licença.</Vazio>
          ) : (
            <ul className="space-y-1 text-sm">
              {licencas.map((l, i) => (
                <li key={`${l.nome}-${i}`} className="text-slate-200">{l.nome} <span className="text-xs text-slate-500">· {l.fonte}{l.habilitada === false ? " · conta desabilitada" : ""}</span></li>
              ))}
            </ul>
          )}
        </Cartao>
      </div>

      <Cartao titulo={`Devices (${dispositivos.length})`} acao={<span className="text-[11px] text-slate-500">Inventário só leitura (Entra, Intune, Google)</span>}>
        <TabelaDispositivos itens={dispositivos} />
      </Cartao>

      <Cartao titulo={`Grupos (${grupos.length})`}>
        {grupos.length === 0 ? <Vazio>Nenhum grupo.</Vazio> : (
          <div className="flex flex-wrap gap-1.5">
            {grupos.map((g, i) => <Selo key={`${g.nome}-${i}`} titulo={g.fonte}>{g.nome}</Selo>)}
          </div>
        )}
      </Cartao>

      <Cartao titulo={<span id="timeline">Timeline de atividade</span>}>
        {!podeTimeline ? (
          <Vazio>A timeline é dado pessoal (LGPD): só administradores ou leitores com permissão concedida podem consultá-la.</Vazio>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap gap-2 text-xs">
              <Link href={filtroLink({ fonte: undefined })} className={`rounded-md border px-2 py-1 ${!f.fonte ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>Todas as fontes</Link>
              {Object.entries(ROTULO_FONTE).map(([v, r]) => (
                <Link key={v} href={filtroLink({ fonte: v })} className={`rounded-md border px-2 py-1 ${f.fonte === v ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>{r}</Link>
              ))}
              <span className="mx-1 border-l border-slate-700" />
              <Link href={filtroLink({ resultado: f.resultado === "FALHA" ? undefined : "FALHA" })} className={`rounded-md border px-2 py-1 ${f.resultado === "FALHA" ? "border-red-600 text-red-200" : "border-slate-700 text-slate-400"}`}>Só falhas</Link>
              <span className="ml-auto flex gap-2">
                <a href={`/api/pessoas/${pessoa.id}/timeline?${consultaExportacao ? `${consultaExportacao}&` : ""}formato=csv`} className="rounded-md border border-slate-700 px-2 py-1 text-slate-300 hover:border-marca-500">Exportar CSV</a>
                <a href={`/api/pessoas/${pessoa.id}/timeline?${consultaExportacao ? `${consultaExportacao}&` : ""}formato=json`} className="rounded-md border border-slate-700 px-2 py-1 text-slate-300 hover:border-marca-500">JSON</a>
              </span>
            </div>
            {/* Busca avançada: formulário GET simples (funciona sem JavaScript). */}
            <form method="get" action={`/pessoas/${pessoa.id}#timeline`} className="mb-4 grid gap-2 rounded-lg border border-slate-800 p-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
              {f.fonte ? <input type="hidden" name="fonte" value={f.fonte} /> : null}
              {f.resultado ? <input type="hidden" name="resultado" value={f.resultado} /> : null}
              <label className="flex flex-col gap-1 text-slate-400">Envolvimento
                <select name="papel" defaultValue={f.papel} className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200">
                  <option value="ator">Feito pela pessoa</option>
                  <option value="alvo">Sobre a pessoa</option>
                  <option value="ambos">Os dois</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-slate-400">IP
                <input name="ip" defaultValue={f.ip ?? ""} maxLength={45} placeholder="203.0.113.7" className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200" />
              </label>
              <label className="flex flex-col gap-1 text-slate-400">País
                <input name="pais" defaultValue={f.pais ?? ""} maxLength={60} placeholder="BR" className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200" />
              </label>
              <label className="flex flex-col gap-1 text-slate-400">Aplicativo
                <input name="aplicativo" defaultValue={f.aplicativo ?? ""} maxLength={100} placeholder="Office 365" className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200" />
              </label>
              <label className="flex flex-col gap-1 text-slate-400">De
                <input type="date" name="de" defaultValue={f.de ?? ""} className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200" />
              </label>
              <label className="flex flex-col gap-1 text-slate-400">Até
                <input type="date" name="ate" defaultValue={f.ate ?? ""} className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200" />
              </label>
              <div className="flex items-center gap-3 sm:col-span-3 lg:col-span-6">
                <button type="submit" className="rounded-md border border-marca-600 px-3 py-1 font-semibold text-marca-300 hover:bg-marca-600/20">Filtrar</button>
                {temFiltroAvancado ? <Link href={filtroLink({ papel: undefined, ip: undefined, pais: undefined, aplicativo: undefined, de: undefined, ate: undefined })} className="text-slate-400 hover:underline">Limpar busca</Link> : null}
              </div>
            </form>
            {eventos.length === 0 ? (
              <Vazio>{f.antes ? "Não há eventos mais antigos com estes filtros." : "Nenhum evento com estes filtros no período retido."}</Vazio>
            ) : (
              <div className="-mx-5 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-left uppercase tracking-wider text-slate-500">
                      <th className="px-5 py-2">Quando</th>
                      <th className="px-5 py-2">Atividade</th>
                      <th className="px-5 py-2">Resultado</th>
                      <th className="px-5 py-2 hidden md:table-cell">Origem</th>
                      <th className="px-5 py-2 hidden lg:table-cell">Alvo ou aplicativo</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {eventos.map((e) => (
                      <tr key={`${e.id}-${e.ocorridoEm.toISOString()}`}>
                        <td className="px-5 py-2 whitespace-nowrap text-slate-300">{dataHora(e.ocorridoEm)}</td>
                        <td className="px-5 py-2 text-slate-200">{e.atividade}<p className="text-slate-500">{MAPA_FONTE.get(e.fonte)}</p></td>
                        <td className="px-5 py-2">
                          {e.resultado === "SUCESSO" ? <Selo classe="border-emerald-800/70 bg-emerald-950/60 text-emerald-300">Sucesso</Selo> : e.resultado === "FALHA" ? <Selo classe="border-red-800/70 bg-red-950/60 text-red-300">Falha</Selo> : <Selo>?</Selo>}
                        </td>
                        <td className="px-5 py-2 hidden md:table-cell text-slate-400">{[e.ip, e.cidade, e.pais].filter(Boolean).join(" · ") || "—"}</td>
                        <td className="px-5 py-2 hidden lg:table-cell text-slate-400">{e.alvo ?? e.aplicativo ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {proximaPagina ? (
              <div className="mt-3 text-center">
                <Link href={proximaPagina} className="text-xs text-marca-400 hover:underline">Carregar eventos mais antigos →</Link>
              </div>
            ) : null}
            <p className="mt-3 text-[11px] text-slate-600">Esta consulta, com os filtros usados, foi registrada no log de auditoria, assim como cada exportação.</p>
          </>
        )}
      </Cartao>
    </main>
  );
}
