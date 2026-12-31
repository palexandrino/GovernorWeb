"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { chamarApi } from "@/components/chamarApi";

type Estado = "ABERTA" | "RECONHECIDA" | "FALSO_POSITIVO";

/** ADMIN: reconhecer, marcar como falso positivo (com nota opcional) ou reabrir uma detecção. */
export default function TriagemDeteccao({ id, estado }: { id: string; estado: string }) {
  const router = useRouter();
  const [erro, setErro] = useState<string | null>(null);
  const [nota, setNota] = useState("");
  const [abrindoNota, setAbrindoNota] = useState(false);
  const [enviando, setEnviando] = useState(false);

  async function triar(novo: Estado, comNota = false) {
    setEnviando(true);
    const r = await chamarApi(`/api/deteccoes/${id}/triagem`, "POST", { estado: novo, ...(comNota && nota.trim() ? { nota: nota.trim() } : {}) });
    setEnviando(false);
    if (!r.ok) return setErro(r.erro);
    setAbrindoNota(false);
    setNota("");
    router.refresh();
  }

  if (erro) return <span className="text-xs text-red-300">{erro}</span>;
  if (estado !== "ABERTA") {
    return (
      <button type="button" disabled={enviando} onClick={() => triar("ABERTA")} className="text-xs text-slate-500 hover:text-white">
        Reabrir
      </button>
    );
  }
  if (abrindoNota) {
    return (
      <span className="flex flex-wrap items-center gap-1 text-xs">
        <input
          value={nota}
          onChange={(e) => setNota(e.target.value)}
          maxLength={500}
          placeholder="Motivo (opcional), ex.: VPN da empresa"
          aria-label="Motivo do falso positivo"
          className="w-56 rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-slate-200"
        />
        <button type="button" disabled={enviando} onClick={() => triar("FALSO_POSITIVO", true)} className="rounded-md border border-slate-600 px-2 py-0.5 text-slate-200">Confirmar</button>
        <button type="button" onClick={() => setAbrindoNota(false)} className="rounded-md border border-slate-800 px-2 py-0.5 text-slate-400">Cancelar</button>
      </span>
    );
  }
  return (
    <span className="flex gap-1 text-xs">
      <button type="button" disabled={enviando} onClick={() => triar("RECONHECIDA")} className="rounded-md border border-sky-800 px-2 py-0.5 text-sky-200 hover:bg-sky-900/30">Reconhecer</button>
      <button type="button" disabled={enviando} onClick={() => setAbrindoNota(true)} className="rounded-md border border-slate-700 px-2 py-0.5 text-slate-300 hover:border-slate-500">Falso positivo</button>
    </span>
  );
}
