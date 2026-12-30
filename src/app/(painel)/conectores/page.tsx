import type { Metadata } from "next";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { Cabecalho, Cartao, Selo, Vazio, dataHora, ROTULO_CONECTOR } from "@/components/ui";
import NovoConector from "./NovoConector";
import AcoesConector from "./AcoesConector";

export const metadata: Metadata = { title: "Conectores · GovernorWeb" };

type Resumo = { contas?: number; eventosNovos?: number; constatacoesAbertas?: number; avisos?: string; duracaoSegundos?: number };

export default async function Conectores() {
  const sessao = await exigirSessao();
  const admin = sessao.papel === "ADMIN";
  const conectores = await comOrganizacao(sessao, (tx) =>
    tx.conector.findMany({
      orderBy: { criadoEm: "asc" },
      include: {
        _count: { select: { contas: { where: { removidaEm: null } } } },
        coletas: { orderBy: { criadaEm: "desc" }, take: 5, select: { id: true, estado: true, criadaEm: true, concluidaEm: true, erro: true, resumo: true } },
      },
    }),
  );
  // Só o identificador público do app (aparece na tela de consentimento da Microsoft).
  const clientIdMs = process.env.GW_MS_CLIENT_ID ?? "";

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Cabecalho
        titulo="Conectores"
        descricao="Tenants Microsoft e domínios Google monitorados. Toda coleta é somente leitura: o GovernorWeb não cria, altera nem apaga nada nas fontes."
      />

      {admin ? <NovoConector /> : null}

      {conectores.length === 0 ? (
        <Cartao><Vazio>Nenhum conector cadastrado.</Vazio></Cartao>
      ) : (
        conectores.map((c) => {
          const admConsent =
            c.tipo === "MICROSOFT" && clientIdMs
              ? `https://login.microsoftonline.com/${encodeURIComponent(c.identificadorExterno)}/adminconsent?client_id=${encodeURIComponent(clientIdMs)}`
              : null;
          return (
            <Cartao
              key={c.id}
              titulo={
                <span className="flex flex-wrap items-center gap-2">
                  {c.nome}
                  <Selo>{ROTULO_CONECTOR[c.tipo] ?? c.tipo}</Selo>
                  <Selo classe={c.estado === "ATIVO" ? "border-emerald-800/70 bg-emerald-950/60 text-emerald-300" : c.estado === "ERRO" ? "border-red-800/70 bg-red-950/60 text-red-300" : undefined}>{c.estado}</Selo>
                </span>
              }
              acao={admin ? <AcoesConector id={c.id} nome={c.nome} /> : null}
            >
              <div className="grid gap-4 md:grid-cols-3">
                <div className="space-y-1 text-sm">
                  <p className="text-slate-400">{c.tipo === "MICROSOFT" ? "Tenant" : "Domínio"}: <span className="font-mono text-slate-200">{c.identificadorExterno}</span></p>
                  {c.tipo === "GOOGLE" ? <p className="text-slate-400">Admin delegado: <span className="text-slate-200">{String((c.configuracao as { adminDelegado?: string }).adminDelegado ?? "—")}</span></p> : null}
                  <p className="text-slate-400">Contas ativas na base: <span className="text-slate-200">{c._count.contas}</span></p>
                  <p className="text-slate-400">Última coleta: <span className="text-slate-200">{dataHora(c.ultimaColetaEm)}</span></p>
                  {c.ultimoErro ? <p className="text-red-300">{c.ultimoErro}</p> : null}
                  {admin && admConsent ? (
                    <a href={admConsent} target="_blank" rel="noopener noreferrer" className="inline-block pt-1 text-xs text-marca-400 hover:underline">
                      Abrir consentimento do administrador do tenant →
                    </a>
                  ) : null}
                </div>
                <div className="md:col-span-2">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">Coletas recentes</p>
                  {c.coletas.length === 0 ? (
                    <p className="text-sm text-slate-500">Nenhuma coleta ainda.</p>
                  ) : (
                    <ul className="space-y-1.5 text-xs">
                      {c.coletas.map((k) => {
                        const r = k.resumo as Resumo;
                        return (
                          <li key={k.id} className="rounded-md border border-slate-800 px-3 py-2">
                            <span className="text-slate-300">{dataHora(k.criadaEm)}</span>{" "}
                            <Selo classe={k.estado === "CONCLUIDA" ? "border-emerald-800/70 bg-emerald-950/60 text-emerald-300" : k.estado === "FALHOU" ? "border-red-800/70 bg-red-950/60 text-red-300" : undefined}>{k.estado}</Selo>
                            {k.estado === "CONCLUIDA" ? (
                              <span className="ml-2 text-slate-400">
                                {r.contas ?? 0} contas · {r.eventosNovos ?? 0} eventos novos · {r.constatacoesAbertas ?? 0} constatações · {r.duracaoSegundos ?? 0}s
                              </span>
                            ) : null}
                            {k.erro ? <span className="ml-2 text-red-300">{k.erro}</span> : null}
                            {r.avisos ? <p className="mt-1 text-amber-300/80">Avisos: {r.avisos}</p> : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            </Cartao>
          );
        })
      )}
    </main>
  );
}
