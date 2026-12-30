import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { diasAte, situacaoCredencial, type SituacaoCredencial } from "@/lib/identidade/recursos";
import { Cabecalho, Cartao, Selo, Vazio, data } from "@/components/ui";

export const metadata: Metadata = { title: "Aplicativos · GovernorWeb" };

const filtros = z.object({ situacao: z.enum(["VENCIDA", "VENCENDO"]).optional().catch(undefined) });

const COR_SITUACAO = new Map<SituacaoCredencial, string>([
  ["VENCIDA", "border-red-700 bg-red-950/40 text-red-300"],
  ["VENCENDO", "border-amber-700 bg-amber-950/40 text-amber-300"],
  ["VALIDA", "border-emerald-700 bg-emerald-950/40 text-emerald-300"],
]);

function textoSituacao(s: SituacaoCredencial, fim: Date | null, agora: Date): string {
  if (!fim) return "Sem data";
  const d = diasAte(fim, agora);
  if (s === "VENCIDA") return `Vencida há ${-d} d`;
  return s === "VENCENDO" ? `Vence em ${d} d` : `Válida até ${data(fim)}`;
}

export default async function Aplicativos(props: PageProps<"/aplicativos">) {
  const sessao = await exigirSessao();
  const f = filtros.parse(await props.searchParams);
  const agora = new Date();
  const limite30 = new Date(agora.getTime() + 30 * 86_400_000);

  const apps = await comOrganizacao(sessao, (tx) =>
    tx.aplicativo.findMany({
      where: f.situacao
        ? { credenciais: { some: f.situacao === "VENCIDA" ? { fim: { lte: agora } } : { fim: { gt: agora, lte: limite30 } } } }
        : {},
      orderBy: { nome: "asc" },
      take: 500,
      include: { conector: { select: { nome: true } }, credenciais: { orderBy: { fim: "asc" } } },
    }),
  );

  const todas = apps.flatMap((a) => a.credenciais.map((c) => situacaoCredencial(c.fim, agora)));
  const vencidas = todas.filter((s) => s === "VENCIDA").length;
  const vencendo = todas.filter((s) => s === "VENCENDO").length;

  const aba = (rotulo: string, valor?: string) => {
    const ativo = f.situacao === valor;
    return (
      <Link href={valor ? `/aplicativos?situacao=${valor}` : "/aplicativos"} className={`rounded-md border px-3 py-1.5 ${ativo ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>
        {rotulo}
      </Link>
    );
  };

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Cabecalho
        titulo="Aplicativos e credenciais"
        descricao="Registros de aplicativo e service principals com segredo ou certificado. O GovernorWeb lê só os metadados (nome, tipo, início e fim): o valor da credencial nunca é coletado."
        acao={<div className="flex gap-2 text-xs">{aba("Todos")}{aba(`Vencidas (${vencidas})`, "VENCIDA")}{aba(`Vencem em 30 dias (${vencendo})`, "VENCENDO")}</div>}
      />

      <Cartao>
        {apps.length === 0 ? (
          <Vazio>{f.situacao ? "Nenhum aplicativo nessa situação." : "Nenhum aplicativo coletado ainda. A coleta precisa da permissão Application.Read.All (veja docs/permissions.md)."}</Vazio>
        ) : (
          <ul className="divide-y divide-slate-800">
            {apps.map((a) => (
              <li key={a.id} className="space-y-2 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm text-slate-100">{a.nome}</p>
                    <p className="text-xs text-slate-500">
                      {a.tipo === "REGISTRO" ? "Registro de aplicativo" : "Service principal"}
                      {a.doProprioTenant === false ? " · de outro tenant" : ""} · {a.conector.nome}
                      {a.appId ? <span className="font-mono"> · {a.appId}</span> : null}
                    </p>
                  </div>
                  {a.tipo === "REGISTRO" ? (
                    a.donos.length ? <p className="text-xs text-slate-400">Donos: {a.donos.join(", ")}</p> : <Selo classe="border-amber-700 bg-amber-950/40 text-amber-300">Sem dono</Selo>
                  ) : null}
                </div>
                <ul className="flex flex-wrap gap-2">
                  {a.credenciais.map((c) => {
                    const s = situacaoCredencial(c.fim, agora);
                    return (
                      <li key={c.id} className="rounded-md border border-slate-800 px-2 py-1 text-xs">
                        <span className="text-slate-300">{c.tipo === "SEGREDO" ? "Segredo" : "Certificado"}{c.nome ? ` · ${c.nome}` : ""}</span>{" "}
                        <Selo classe={COR_SITUACAO.get(s)}>{textoSituacao(s, c.fim, agora)}</Selo>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </Cartao>
    </main>
  );
}
