import type { Metadata } from "next";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";

export const metadata: Metadata = { title: "Visão geral · GovernorWeb" };

export default async function VisaoGeral() {
  const sessao = await exigirSessao();
  const [conectores, pessoas, contas] = await comOrganizacao(sessao, (tx) =>
    Promise.all([tx.conector.count(), tx.pessoa.count(), tx.conta.count()]),
  );

  const cartoes = [
    { titulo: "Conectores", valor: conectores, nota: "Tenants e domínios ligados" },
    { titulo: "Pessoas", valor: pessoas, nota: "Identidades unificadas" },
    { titulo: "Contas", valor: contas, nota: "Contas em todas as fontes" },
  ];

  return (
    <main className="mx-auto max-w-6xl space-y-8 px-6 py-10">
      <div className="grid gap-4 sm:grid-cols-3">
        {cartoes.map((c) => (
          <div key={c.titulo} className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <p className="text-xs font-semibold uppercase tracking-wider text-marca-400">{c.titulo}</p>
            <p className="mt-2 text-4xl font-bold text-white">{c.valor}</p>
            <p className="mt-1 text-sm text-slate-400">{c.nota}</p>
          </div>
        ))}
      </div>
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
        <h2 className="text-lg font-semibold text-white">Fundação pronta</h2>
        <p className="mt-1 text-sm text-slate-400">
          Os conectores chegam na Fase 1a. Toda coleta é somente leitura e passa pela allowlist do cliente HTTP.
        </p>
      </div>
    </main>
  );
}
