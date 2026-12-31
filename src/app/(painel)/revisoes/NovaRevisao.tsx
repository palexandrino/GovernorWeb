"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { chamarApi } from "@/components/chamarApi";

type Escopo = "PRIVILEGIADAS" | "CONVIDADOS" | "CONECTOR" | "INATIVAS_90D";

/** ADMIN: abre uma campanha de revisão de acesso. O banco congela a foto das contas do escopo. */
export default function NovaRevisao({ escopos, conectores }: { escopos: { valor: Escopo; rotulo: string }[]; conectores: { id: string; nome: string }[] }) {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [nome, setNome] = useState("");
  const [escopo, setEscopo] = useState<Escopo>("PRIVILEGIADAS");
  const [conectorId, setConectorId] = useState(conectores[0]?.id ?? "");
  const [prazoDias, setPrazoDias] = useState(14);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function abrir(e: React.FormEvent) {
    e.preventDefault();
    setEnviando(true);
    setErro(null);
    const r = await chamarApi("/api/revisoes", "POST", { nome, escopo, prazoDias, ...(escopo === "CONECTOR" ? { conectorId } : {}) });
    setEnviando(false);
    if (!r.ok) return setErro(r.erro);
    const id = (r.dados as { id?: string }).id;
    router.push(id ? `/revisoes/${id}` : "/revisoes");
    router.refresh();
  }

  if (!aberto) {
    return (
      <button type="button" onClick={() => setAberto(true)} className="rounded-md bg-marca-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-marca-500">
        Nova revisão
      </button>
    );
  }
  return (
    <form onSubmit={abrir} className="grid gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-sm sm:grid-cols-2">
      <label className="flex flex-col gap-1 sm:col-span-2">
        <span className="text-xs text-slate-400">Nome</span>
        <input value={nome} onChange={(e) => setNome(e.target.value)} required minLength={3} maxLength={120} placeholder="Ex.: Revisão semestral de admins (1º sem. 2027)" className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100" />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-slate-400">Escopo</span>
        <select value={escopo} onChange={(e) => setEscopo(e.target.value as Escopo)} className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100">
          {escopos.map((s) => (
            <option key={s.valor} value={s.valor}>{s.rotulo}</option>
          ))}
        </select>
      </label>
      {escopo === "CONECTOR" ? (
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-400">Conector</span>
          <select value={conectorId} onChange={(e) => setConectorId(e.target.value)} className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100">
            {conectores.map((c) => (
              <option key={c.id} value={c.id}>{c.nome}</option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="flex flex-col gap-1">
        <span className="text-xs text-slate-400">Prazo (dias)</span>
        <input type="number" value={prazoDias} min={1} max={180} onChange={(e) => setPrazoDias(Number(e.target.value))} className="w-28 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100" />
      </label>
      <p className="text-xs text-slate-500 sm:col-span-2">
        Ao abrir, o GovernorWeb congela uma foto de cada conta do escopo (fonte, roles privilegiadas, MFA e último login). Essa foto é a evidência e não muda depois. Revogar é recomendação: nada é alterado no tenant.
      </p>
      {erro ? <p className="text-xs text-red-300 sm:col-span-2">{erro}</p> : null}
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" disabled={enviando} className="rounded-md bg-marca-600 px-3 py-1.5 font-medium text-white hover:bg-marca-500 disabled:opacity-60">Abrir revisão</button>
        <button type="button" onClick={() => setAberto(false)} className="rounded-md border border-slate-700 px-3 py-1.5 text-slate-300">Cancelar</button>
      </div>
    </form>
  );
}
