"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { chamarApi } from "@/components/chamarApi";

/** ADMIN: manter ou revogar (com motivo) um item da revisão aberta. Pode mudar de ideia até encerrar. */
export default function DecisaoItem({ revisaoId, itemId, decisao }: { revisaoId: string; itemId: string; decisao: string }) {
  const router = useRouter();
  const [erro, setErro] = useState<string | null>(null);
  const [motivo, setMotivo] = useState("");
  const [revogando, setRevogando] = useState(false);
  const [enviando, setEnviando] = useState(false);

  async function decidir(nova: "MANTER" | "REVOGAR") {
    setEnviando(true);
    setErro(null);
    const r = await chamarApi(`/api/revisoes/${revisaoId}/itens/${itemId}`, "POST", { decisao: nova, ...(nova === "REVOGAR" ? { justificativa: motivo.trim() } : {}) });
    setEnviando(false);
    if (!r.ok) return setErro(r.erro);
    setRevogando(false);
    setMotivo("");
    router.refresh();
  }

  if (revogando) {
    return (
      <span className="flex flex-wrap items-center gap-1 text-xs">
        <input
          value={motivo}
          onChange={(e) => setMotivo(e.target.value)}
          maxLength={500}
          placeholder="O que revogar e por quê"
          aria-label="Motivo da revogação"
          className="w-64 rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-slate-200"
        />
        <button type="button" disabled={enviando || motivo.trim().length < 5} onClick={() => decidir("REVOGAR")} className="rounded-md border border-red-800 px-2 py-0.5 text-red-200 disabled:opacity-50">Confirmar</button>
        <button type="button" onClick={() => setRevogando(false)} className="rounded-md border border-slate-800 px-2 py-0.5 text-slate-400">Cancelar</button>
        {erro ? <span className="w-full text-red-300">{erro}</span> : null}
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-1 text-xs">
      <button type="button" disabled={enviando || decisao === "MANTER"} onClick={() => decidir("MANTER")} className="rounded-md border border-emerald-800 px-2 py-0.5 text-emerald-200 hover:bg-emerald-900/30 disabled:opacity-40">Manter</button>
      <button type="button" disabled={enviando} onClick={() => setRevogando(true)} className="rounded-md border border-red-800 px-2 py-0.5 text-red-200 hover:bg-red-900/30">Revogar</button>
      {erro ? <span className="w-full text-red-300">{erro}</span> : null}
    </span>
  );
}
