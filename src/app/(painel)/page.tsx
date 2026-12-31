import type { Metadata } from "next";
import Link from "next/link";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { Cartao, Selo, SeloColetor, SeloLacuna, SeloSeveridade, Vazio, dataHora, ROTULO_CONECTOR } from "@/components/ui";
import { avaliarLacuna, estadoColetor } from "@/lib/coleta/operacao";
import { calcularRiscos } from "@/lib/risco/calcular";
import { contarMudancasPorTipo } from "@/lib/drift/consulta";

export const metadata: Metadata = { title: "Visão geral · GovernorWeb" };

const ORDEM = ["CRITICA", "ALTA", "MEDIA", "BAIXA"] as const;

export default async function VisaoGeral() {
  const sessao = await exigirSessao();
  const dados = await comOrganizacao(sessao, async (tx) => {
    const [pessoas, contas, privilegiadas, semMfaAdmins, conectores, porSeveridade, principais, concluidas, sinal] = await Promise.all([
      tx.pessoa.count({ where: { situacao: { not: "DESCONHECIDA" } } }),
      tx.conta.count({ where: { removidaEm: null } }),
      tx.conta.count({ where: { removidaEm: null, habilitada: true, papeis: { some: { privilegiado: true, atribuicao: "ATIVA" } } } }),
      tx.constatacao.count({ where: { resolvidaEm: null, regra: "ADMIN_SEM_MFA" } }),
      tx.conector.findMany({ orderBy: { criadoEm: "asc" }, select: { id: true, nome: true, tipo: true, estado: true, ultimaColetaEm: true, ultimoErro: true, criadoEm: true } }),
      tx.constatacao.groupBy({ by: ["severidade"], where: { resolvidaEm: null }, _count: true }),
      // Críticas primeiro: a ordem alfabética do banco poria "ALTA" antes de "CRITICA".
      Promise.all(
        (["CRITICA", "ALTA"] as const).map((severidade) =>
          tx.constatacao.findMany({
            where: { resolvidaEm: null, severidade },
            orderBy: { primeiraVezEm: "asc" },
            take: 6,
            select: { id: true, titulo: true, severidade: true, pessoaId: true },
          }),
        ),
      ).then((listas) => listas.flat().slice(0, 6)),
      // Última coleta completa concluída por conector (testes de acesso não contam).
      tx.coleta.groupBy({ by: ["conectorId"], where: { estado: "CONCLUIDA", modo: "COMPLETA" }, _max: { concluidaEm: true } }),
      tx.coletorInstancia.aggregate({ _max: { vistoEm: true } }),
    ]);
    // Fase 1b: aplicativos e devices (contados pelas constatações abertas, mesma fonte da postura).
    const [aplicativos, credenciaisAtencao, dispositivos, dispositivosRisco] = await Promise.all([
      tx.aplicativo.count(),
      tx.constatacao.count({ where: { resolvidaEm: null, regra: { in: ["CREDENCIAL_VENCIDA", "CREDENCIAL_VENCENDO"] } } }),
      tx.dispositivo.count({ where: { habilitado: { not: false } } }),
      tx.dispositivo.count({ where: { habilitado: { not: false }, OR: [{ criptografado: false }, { conformidade: "NAO_CONFORME" }] } }),
    ]);
    // Fase 1c: detecções (só contagem, sem evidência) e pessoas com score alto ou crítico.
    const [deteccoes, riscos, mudancas] = await Promise.all([
      tx.$queryRaw<{ severidade: string; n: bigint }[]>`SELECT severidade, sum(n)::bigint AS n FROM deteccao_contagem_por_pessoa(now() - interval '30 days') GROUP BY severidade`,
      calcularRiscos(tx),
      contarMudancasPorTipo(tx, 7),
    ]);
    const emRisco = [...riscos.values()].filter((r) => r.faixa === "ALTO" || r.faixa === "CRITICO");
    return {
      pessoas, contas, privilegiadas, semMfaAdmins, conectores, porSeveridade, principais, concluidas, sinal, aplicativos, credenciaisAtencao, dispositivos, dispositivosRisco,
      deteccoes: new Map(deteccoes.map((d) => [d.severidade, Number(d.n)])),
      emRisco: { total: emRisco.length, criticos: emRisco.filter((r) => r.faixa === "CRITICO").length },
      mudancas: new Map(mudancas.map((m) => [m.tipo, m._count._all])),
    };
  });

  const agora = new Date();
  const admin = sessao.papel === "ADMIN";
  const ultimaPorConector = new Map(dados.concluidas.map((g) => [g.conectorId, g._max.concluidaEm]));
  const ultimoSinal = dados.sinal._max.vistoEm;
  const contagem = new Map(dados.porSeveridade.map((g) => [g.severidade, g._count]));
  const totalAbertas = [...contagem.values()].reduce((a, b) => a + b, 0);
  const totalDeteccoes = [...dados.deteccoes.values()].reduce((a, b) => a + b, 0);
  const totalMudancas = [...dados.mudancas.values()].reduce((a, b) => a + b, 0);
  const cartoes = [
    { titulo: "Pessoas", valor: dados.pessoas, nota: "Identidades unificadas entre as fontes", href: "/pessoas" },
    { titulo: "Contas", valor: dados.contas, nota: `${dados.conectores.length} ${dados.conectores.length === 1 ? "fonte conectada" : "fontes conectadas"}`, href: "/conectores" },
    { titulo: "Contas privilegiadas", valor: dados.privilegiadas, nota: dados.semMfaAdmins ? `${dados.semMfaAdmins} sem MFA` : "Todas com MFA registrado", href: "/postura" },
    { titulo: "Constatações abertas", valor: totalAbertas, nota: `${contagem.get("CRITICA") ?? 0} críticas · ${contagem.get("ALTA") ?? 0} altas`, href: "/postura" },
    { titulo: "Aplicativos com credencial", valor: dados.aplicativos, nota: dados.credenciaisAtencao ? `${dados.credenciaisAtencao} credenciais vencidas ou vencendo` : "Nenhuma credencial vencendo em 30 dias", href: "/aplicativos" },
    { titulo: "Devices", valor: dados.dispositivos, nota: dados.dispositivosRisco ? `${dados.dispositivosRisco} sem criptografia ou fora de conformidade` : "Nenhum com risco apontado", href: "/dispositivos" },
    { titulo: "Detecções (30 dias)", valor: totalDeteccoes, nota: totalDeteccoes ? `${dados.deteccoes.get("CRITICA") ?? 0} críticas · ${dados.deteccoes.get("ALTA") ?? 0} altas` : "Nenhum sinal de ataque nos logs", href: "/deteccoes" },
    { titulo: "Pessoas em risco alto", valor: dados.emRisco.total, nota: dados.emRisco.total ? `${dados.emRisco.criticos} em risco crítico` : "Nenhuma com score acima de 50", href: "/pessoas?ordem=risco" },
    { titulo: "Mudanças (7 dias)", valor: totalMudancas, nota: totalMudancas ? notaMudancas(dados.mudancas.get("PRIVILEGIO_CONCEDIDO") ?? 0, dados.mudancas.get("MFA_REMOVIDO") ?? 0) : "Nada mudou desde as coletas anteriores", href: "/mudancas?dias=7" },
  ];

  return (
    <main className="mx-auto max-w-6xl space-y-8 px-6 py-10">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {cartoes.map((c) => (
          <Link key={c.titulo} href={c.href} className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 transition-colors hover:border-slate-600">
            <p className="text-xs font-semibold uppercase tracking-wider text-marca-400">{c.titulo}</p>
            <p className="mt-2 text-4xl font-bold text-white">{c.valor}</p>
            <p className="mt-1 text-sm text-slate-400">{c.nota}</p>
          </Link>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <Cartao titulo="O que pede atenção" className="lg:col-span-3" acao={<Link href="/postura" className="text-xs text-marca-400 hover:underline">Ver postura →</Link>}>
          {dados.principais.length === 0 ? (
            <Vazio>Nenhuma constatação crítica ou alta em aberto.</Vazio>
          ) : (
            <ul className="divide-y divide-slate-800">
              {dados.principais.map((k) => (
                <li key={k.id} className="flex items-center justify-between gap-3 py-2.5">
                  {k.pessoaId ? (
                    <Link href={`/pessoas/${k.pessoaId}`} className="text-sm text-slate-200 hover:underline">{k.titulo}</Link>
                  ) : (
                    <span className="text-sm text-slate-200">{k.titulo}</span>
                  )}
                  <SeloSeveridade valor={k.severidade} />
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            {ORDEM.map((s) => (
              <span key={s} className="flex items-center gap-1.5 text-xs text-slate-400">
                <SeloSeveridade valor={s} /> {contagem.get(s) ?? 0}
              </span>
            ))}
          </div>
        </Cartao>

        <Cartao titulo="Fontes" className="lg:col-span-2" acao={<Link href="/conectores" className="text-xs text-marca-400 hover:underline">Gerenciar →</Link>}>
          <div className="mb-3">
            <SeloColetor estado={estadoColetor(ultimoSinal, agora)} ultimoSinal={ultimoSinal} />
          </div>
          {dados.conectores.length === 0 ? (
            <Vazio>Nenhuma fonte conectada ainda.</Vazio>
          ) : (
            <ul className="space-y-3">
              {dados.conectores.map((c) => {
                const lacuna = avaliarLacuna(c.tipo, ultimaPorConector.get(c.id) ?? null, c.criadoEm, agora);
                return (
                  <li key={c.id} className="rounded-lg border border-slate-800 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-medium text-white">{c.nome}</p>
                      <span className="flex gap-1">
                        <SeloLacuna nivel={lacuna.nivel} mensagem={lacuna.mensagem} />
                        <Selo classe={c.estado === "ATIVO" ? "border-emerald-800/70 bg-emerald-950/60 text-emerald-300" : c.estado === "ERRO" ? "border-red-800/70 bg-red-950/60 text-red-300" : undefined}>{c.estado}</Selo>
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">{ROTULO_CONECTOR[c.tipo] ?? c.tipo} · última coleta {dataHora(c.ultimaColetaEm)}</p>
                    {lacuna.nivel !== "OK" ? <p className="mt-1 text-xs text-amber-300/90">{lacuna.mensagem}</p> : null}
                    {/* Detalhe do erro só para ADMIN (pode citar tenant ou permissão). */}
                    {admin && c.ultimoErro ? <p className="mt-1 text-xs text-red-300">{c.ultimoErro}</p> : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Cartao>
      </div>
    </main>
  );
}

/** Resumo do card de mudanças, com plural certo ("1 role concedida", "2 roles concedidas"). */
function notaMudancas(concedidas: number, mfaRemovido: number): string {
  const roles = concedidas === 1 ? "1 role privilegiada concedida" : `${concedidas} roles privilegiadas concedidas`;
  const mfa = mfaRemovido === 1 ? "1 conta perdeu o MFA" : `${mfaRemovido} contas perderam o MFA`;
  return `${roles} · ${mfa}`;
}
