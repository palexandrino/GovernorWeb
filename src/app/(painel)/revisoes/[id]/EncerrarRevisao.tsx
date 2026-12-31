"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { chamarApi } from "@/components/chamarApi";

/** ADMIN: encerra a campanha. Pede confirmação na própria tela (sem janela do navegador). */
export default function EncerrarRevisao({ id, pendentes }: { id: string; pendentes: number }) {
  const router = useRouter();
  const [confirmando, setConfirmando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function encerrar() {
    setEnviando(true);
    const r = await chamarApi(`/api/revisoes/${id}/encerrar`, "POST");
    setEnviando(false);
    if (!r.ok) return setErro(r.erro);
    setConfirmando(false);
    router.refresh();
  }

  if (!confirmando) {
    return (
      <button type="button" onClick={() => setConfirmando(true)} className="rounded-md border border-slate-600 px-3 py-1.5 text-sm text-slate-200 hover:border-slate-400">
        Encerrar revisão
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-slate-300">
        As decisões ficam definitivas{pendentes ? ` e ${pendentes} ${pendentes === 1 ? "item pendente vira" : "itens pendentes viram"} "sem decisão"` : ""}.
      </span>
      <button type="button" disabled={enviando} onClick={encerrar} className="rounded-md border border-amber-700 px-2 py-1 text-amber-200">Confirmar encerramento</button>
      <button type="button" onClick={() => setConfirmando(false)} className="rounded-md border border-slate-800 px-2 py-1 text-slate-400">Cancelar</button>
      {erro ? <span className="w-full text-red-300">{erro}</span> : null}
    </span>
  );
}
