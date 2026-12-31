/**
 * Detecções de ameaça de identidade (M12). A evidência (país, IP, horários) é dado de atividade
 * da pessoa: só ADMIN ou leitor com acesso à timeline veem a lista (a RLS também filtra), e cada
 * consulta fica na trilha de auditoria. Os demais perfis veem só as contagens.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { MAPA_REGRAS_DETECCAO, REGRAS_DETECCAO } from "@/lib/deteccao/regras";
import { Cabecalho, Cartao, Selo, SeloSeveridade, Vazio, dataHora, ROTULO_SEVERIDADE } from "@/components/ui";
import { Evidencia, SeloEstadoDeteccao } from "@/components/risco";
import TriagemDeteccao from "./TriagemDeteccao";

export const metadata: Metadata = { title: "Detecções · GovernorWeb" };

const LIMITE = 200;
const MAPA_ROTULO_SEVERIDADE = new Map(Object.entries(ROTULO_SEVERIDADE));
const filtros = z.object({
  estado: z.enum(["ABERTA", "RECONHECIDA", "FALSO_POSITIVO", "TODAS"]).default("ABERTA").catch("ABERTA"),
  regra: z.string().regex(/^[A-Z0-9_]{3,60}$/).optional().catch(undefined),
  severidade: z.enum(["CRITICA", "ALTA", "MEDIA", "BAIXA"]).optional().catch(undefined),
});
const ABAS = [
  { valor: "ABERTA", rotulo: "Abertas" },
  { valor: "RECONHECIDA", rotulo: "Reconhecidas" },
  { valor: "FALSO_POSITIVO", rotulo: "Falsos positivos" },
  { valor: "TODAS", rotulo: "Todas" },
] as const;

export default async function Deteccoes(props: PageProps<"/deteccoes">) {
  const sessao = await exigirSessao();
  const f = filtros.parse(await props.searchParams);
  const admin = sessao.papel === "ADMIN";

  const dados = await comOrganizacao(sessao, async (tx) => {
    const membro = await tx.membro.findUnique({ where: { organizacaoId_operadorId: { organizacaoId: sessao.organizacaoId, operadorId: sessao.operadorId } }, select: { papel: true, acessoTimeline: true } });
    const podeVer = membro?.papel === "ADMIN" || membro?.acessoTimeline === true;
    // Contagens sem evidência (função do banco): valem para qualquer membro.
    const contagem = await tx.$queryRaw<{ severidade: string; n: bigint }[]>`
      SELECT severidade, sum(n)::bigint AS n FROM deteccao_contagem_por_pessoa(now() - interval '30 days') GROUP BY severidade`;
    if (!podeVer) return { podeVer, contagem, deteccoes: [] };
    const deteccoes = await tx.deteccao.findMany({
      where: {
        ...(f.estado === "TODAS" ? {} : { estado: f.estado }),
        ...(f.regra ? { regra: f.regra } : {}),
        ...(f.severidade ? { severidade: f.severidade } : {}),
      },
      orderBy: { ocorridaEm: "desc" },
      take: LIMITE,
      include: { conta: { select: { login: true, pessoaId: true, pessoa: { select: { nomeExibicao: true } } } }, conector: { select: { nome: true } } },
    });
    await registrarAuditoria(tx, {
      organizacaoId: sessao.organizacaoId,
      operadorId: sessao.operadorId,
      acao: "DETECCOES_CONSULTADAS",
      alvoTipo: "organizacao",
      alvoId: sessao.organizacaoId,
      detalhes: { quantidade: deteccoes.length, estado: f.estado, regra: f.regra ?? null, severidade: f.severidade ?? null },
    });
    return { podeVer, contagem, deteccoes };
  });

  const total30d = dados.contagem.reduce((s, c) => s + Number(c.n), 0);
  const link = (extra: Partial<Record<"estado" | "regra" | "severidade", string | undefined>>) => {
    const p = new URLSearchParams();
    const v = { estado: f.estado, regra: f.regra, severidade: f.severidade, ...extra };
    if (v.estado && v.estado !== "ABERTA") p.set("estado", v.estado);
    if (v.regra) p.set("regra", v.regra);
    if (v.severidade) p.set("severidade", v.severidade);
    const s = p.toString();
    return `/deteccoes${s ? `?${s}` : ""}`;
  };

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Cabecalho
        titulo="Detecções"
        descricao="Sinais de ataque à identidade encontrados nos logs de cada coleta, com regras declarativas no estilo Sigma e referência ao MITRE ATT&CK. A triagem fica registrada; quem age é o processo de resposta da empresa."
        acao={
          <div className="flex flex-wrap gap-2 text-xs">
            {(["CRITICA", "ALTA", "MEDIA", "BAIXA"] as const).map((s) => {
              const n = Number(dados.contagem.find((c) => c.severidade === s)?.n ?? 0);
              const rotulo = MAPA_ROTULO_SEVERIDADE.get(s)?.toLowerCase() ?? s;
              return n ? <Selo key={s}>{n} {n === 1 ? rotulo : `${rotulo}s`}</Selo> : null;
            })}
            <span className="self-center text-slate-500">{total30d} nos últimos 30 dias (sem falsos positivos)</span>
          </div>
        }
      />

      {!dados.podeVer ? (
        <Cartao>
          <Vazio>O detalhe das detecções mostra país, IP e horário de acesso das pessoas (dado pessoal, LGPD): só administradores ou leitores com acesso à timeline podem consultá-lo. O score de risco de cada pessoa continua visível em Pessoas.</Vazio>
        </Cartao>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {ABAS.map((a) => (
              <Link key={a.valor} href={link({ estado: a.valor })} className={`rounded-md border px-3 py-1.5 ${f.estado === a.valor ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>{a.rotulo}</Link>
            ))}
            <span className="mx-1 border-l border-slate-700 self-stretch" />
            <Link href={link({ regra: undefined })} className={`rounded-md border px-2 py-1 ${!f.regra ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>Todas as regras</Link>
            {REGRAS_DETECCAO.map((r) => (
              <Link key={r.id} href={link({ regra: r.id })} className={`rounded-md border px-2 py-1 ${f.regra === r.id ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>{r.titulo}</Link>
            ))}
          </div>

          <Cartao>
            {dados.deteccoes.length === 0 ? (
              <Vazio>{f.estado === "ABERTA" ? "Nenhuma detecção aberta. As regras rodam a cada coleta, sobre os logs de login e de auditoria." : "Nenhuma detecção com estes filtros."}</Vazio>
            ) : (
              <ul className="-my-2 divide-y divide-slate-800">
                {dados.deteccoes.map((d) => {
                  const regra = MAPA_REGRAS_DETECCAO.get(d.regra);
                  return (
                    <li key={d.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-slate-100">
                          {d.conta?.pessoaId ? <Link href={`/pessoas/${d.conta.pessoaId}`} className="hover:underline">{d.titulo}</Link> : d.titulo}
                        </p>
                        <p className="text-xs text-slate-500">
                          {dataHora(d.ocorridaEm)} · {d.conector.nome}
                          {d.conta?.pessoa ? ` · ${d.conta.pessoa.nomeExibicao}` : d.conta?.login ? ` · ${d.conta.login}` : ""}
                          {regra ? <> · <a href={`https://attack.mitre.org/techniques/${regra.mitre.id.replace(".", "/")}/`} target="_blank" rel="noopener noreferrer" className="hover:text-marca-400">{regra.mitre.id}</a></> : null}
                        </p>
                        <Evidencia detalhes={d.detalhes} />
                        {d.estado !== "ABERTA" && d.notaTriagem ? <p className="mt-1 text-[11px] text-slate-500">Nota: {d.notaTriagem}</p> : null}
                      </div>
                      <div className="flex flex-col items-end gap-1.5">
                        <span className="flex gap-1">
                          <SeloSeveridade valor={d.severidade} />
                          <SeloEstadoDeteccao estado={d.estado} />
                        </span>
                        {admin ? <TriagemDeteccao id={d.id} estado={d.estado} /> : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Cartao>
          {dados.deteccoes.length === LIMITE ? <p className="text-center text-xs text-slate-500">Mostrando as {LIMITE} mais recentes. Use os filtros para refinar.</p> : null}
          <p className="text-[11px] text-slate-600">Esta consulta foi registrada no log de auditoria (LGPD).</p>
        </>
      )}

      <Cartao titulo="Regras ativas" acao={<a href="https://github.com/palexandrino/GovernorWeb/blob/main/docs/deteccoes.md" target="_blank" rel="noopener noreferrer" className="text-[11px] text-slate-500 hover:text-marca-400">Como funcionam →</a>}>
        <ul className="grid gap-3 md:grid-cols-2">
          {REGRAS_DETECCAO.map((r) => (
            <li key={r.id} className="rounded-lg border border-slate-800 p-3">
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm font-semibold text-slate-100">{r.titulo}</p>
                <SeloSeveridade valor={r.severidade} />
              </div>
              <p className="mt-1 text-xs text-slate-400">{r.descricao}</p>
              <p className="mt-1 text-[11px] text-slate-500">MITRE ATT&CK {r.mitre.id} · {r.mitre.nome}</p>
              <p className="mt-1 text-[11px] text-slate-500"><span className="text-slate-400">O que fazer:</span> {r.recomendacao}</p>
            </li>
          ))}
        </ul>
      </Cartao>
    </main>
  );
}
