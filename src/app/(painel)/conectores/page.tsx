import type { Metadata } from "next";
import Link from "next/link";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { Cabecalho, Cartao, Selo, SeloColetor, SeloLacuna, Vazio, dataHora, ROTULO_CONECTOR } from "@/components/ui";
import { avaliarLacuna, estadoColetor } from "@/lib/coleta/operacao";
import ListaColetas from "./ListaColetas";
import NovoConector from "./NovoConector";
import AcoesConector from "./AcoesConector";
import AgendamentoConector from "./AgendamentoConector";
import { proximaColetaAgendada, ROTULO_INTERVALO, type IntervaloAgendamento } from "@/lib/coleta/agendamento";

export const metadata: Metadata = { title: "Conectores · GovernorWeb" };

export default async function Conectores() {
  const sessao = await exigirSessao();
  const admin = sessao.papel === "ADMIN";
  const { conectores, concluidas, sinal, criadas, admins } = await comOrganizacao(sessao, async (tx) => ({
    conectores: await tx.conector.findMany({
      orderBy: { criadoEm: "asc" },
      include: {
        _count: { select: { contas: { where: { removidaEm: null } } } },
        coletas: { orderBy: { criadaEm: "desc" }, take: 5, select: { id: true, estado: true, modo: true, origem: true, criadaEm: true, concluidaEm: true, erro: true, resumo: true } },
      },
    }),
    // Base da próxima coleta agendada: a última completa criada (manual ou agendada, com ou sem sucesso).
    criadas: await tx.coleta.groupBy({ by: ["conectorId"], where: { modo: "COMPLETA" }, _max: { criadaEm: true } }),
    // Quem agendou ainda é ADMIN? Se não, o agendamento fica suspenso (a função do banco confere o mesmo).
    // Filtro pela organização: a policy de membro também devolve as associações do operador em outras.
    admins: await tx.membro.findMany({ where: { papel: "ADMIN", organizacaoId: sessao.organizacaoId }, select: { operadorId: true } }),
    concluidas: await tx.coleta.groupBy({ by: ["conectorId"], where: { estado: "CONCLUIDA", modo: "COMPLETA" }, _max: { concluidaEm: true } }),
    sinal: await tx.coletorInstancia.aggregate({ _max: { vistoEm: true } }),
  }));
  const agora = new Date();
  const ultimaPorConector = new Map(concluidas.map((g) => [g.conectorId, g._max.concluidaEm]));
  const ultimaCriadaPorConector = new Map(criadas.map((g) => [g.conectorId, g._max.criadaEm]));
  const operadoresAdmin = new Set(admins.map((m) => m.operadorId));
  // Só o identificador público do app (aparece na tela de consentimento da Microsoft).
  const clientIdMs = process.env.GW_MS_CLIENT_ID ?? "";

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Cabecalho
        titulo="Conectores"
        descricao="Tenants Microsoft, domínios Google e organizações do Azure DevOps monitorados. Toda coleta é somente leitura: o GovernorWeb não cria, altera nem apaga nada nas fontes."
        acao={<SeloColetor estado={estadoColetor(sinal._max.vistoEm, agora)} ultimoSinal={sinal._max.vistoEm} />}
      />

      {admin ? <NovoConector /> : null}

      {conectores.length === 0 ? (
        <Cartao><Vazio>Nenhum conector cadastrado.</Vazio></Cartao>
      ) : (
        conectores.map((c) => {
          const lacuna = avaliarLacuna(c.tipo, ultimaPorConector.get(c.id) ?? null, c.criadoEm, agora);
          // Azure DevOps usa o mesmo app: o consentimento no tenant ligado à organização cria o service principal.
          const tenantConsent = c.tipo === "MICROSOFT" ? c.identificadorExterno : c.tipo === "AZURE_DEVOPS" ? (c.configuracao as { tenantId?: string }).tenantId : undefined;
          const admConsent =
            tenantConsent && clientIdMs
              ? `https://login.microsoftonline.com/${encodeURIComponent(tenantConsent)}/adminconsent?client_id=${encodeURIComponent(clientIdMs)}`
              : null;
          return (
            <Cartao
              key={c.id}
              titulo={
                <span className="flex flex-wrap items-center gap-2">
                  {c.nome}
                  <Selo>{ROTULO_CONECTOR[c.tipo] ?? c.tipo}</Selo>
                  <Selo classe={c.estado === "ATIVO" ? "border-emerald-800/70 bg-emerald-950/60 text-emerald-300" : c.estado === "ERRO" ? "border-red-800/70 bg-red-950/60 text-red-300" : undefined}>{c.estado}</Selo>
                  <SeloLacuna nivel={lacuna.nivel} mensagem={lacuna.mensagem} />
                </span>
              }
              acao={admin ? <AcoesConector id={c.id} nome={c.nome} /> : null}
            >
              <div className="grid gap-4 md:grid-cols-3">
                <div className="space-y-1 text-sm">
                  <p className="text-slate-400">{c.tipo === "MICROSOFT" ? "Tenant" : c.tipo === "AZURE_DEVOPS" ? "Organização" : "Domínio"}: <span className="font-mono text-slate-200">{c.identificadorExterno}</span></p>
                  {c.tipo === "AZURE_DEVOPS" ? <p className="text-slate-400">Tenant: <span className="font-mono text-slate-200">{String((c.configuracao as { tenantId?: string }).tenantId ?? "—")}</span></p> : null}
                  {c.tipo === "GOOGLE" ? <p className="text-slate-400">Admin delegado: <span className="text-slate-200">{String((c.configuracao as { adminDelegado?: string }).adminDelegado ?? "—")}</span></p> : null}
                  <p className="text-slate-400">Contas ativas na base: <span className="text-slate-200">{c._count.contas}</span></p>
                  <p className="text-slate-400">Última coleta: <span className="text-slate-200">{dataHora(c.ultimaColetaEm)}</span></p>
                  {admin ? (
                    <AgendamentoConector id={c.id} atual={c.agendamentoHoras} />
                  ) : (
                    <p className="text-slate-400">Coleta automática: <span className="text-slate-200">{c.agendamentoHoras ? ROTULO_INTERVALO[c.agendamentoHoras as IntervaloAgendamento] : "Manual"}</span></p>
                  )}
                  {c.agendamentoHoras && c.agendadoPor && !operadoresAdmin.has(c.agendadoPor) ? (
                    <p className="text-amber-300/90">Agendamento suspenso: quem agendou não é mais ADMIN.{admin ? " Salve de novo para assumir." : " Peça a um ADMIN para salvar de novo."}</p>
                  ) : c.agendamentoHoras ? (
                    <p className="text-slate-400">Próxima coleta prevista: <span className="text-slate-200">{dataHora(proximaColetaAgendada(c.agendamentoHoras, ultimaCriadaPorConector.get(c.id) ?? null, agora))}</span></p>
                  ) : null}
                  {lacuna.nivel !== "OK" ? <p className="text-amber-300/90">{lacuna.mensagem}</p> : null}
                  {/* Detalhe do erro só para ADMIN (pode citar tenant ou permissão). */}
                  {admin && c.ultimoErro ? <p className="text-red-300">{c.ultimoErro}</p> : null}
                  {admin && admConsent ? (
                    <a href={admConsent} target="_blank" rel="noopener noreferrer" className="inline-block pt-1 text-xs text-marca-400 hover:underline">
                      Abrir consentimento do administrador do tenant →
                    </a>
                  ) : null}
                </div>
                <div className="md:col-span-2">
                  <div className="mb-2 flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Coletas recentes</p>
                    <Link href={`/conectores/${c.id}`} className="text-xs text-marca-400 hover:underline">Histórico completo →</Link>
                  </div>
                  <ListaColetas coletas={c.coletas} admin={admin} />
                </div>
              </div>
            </Cartao>
          );
        })
      )}
    </main>
  );
}
