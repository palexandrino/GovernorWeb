"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { chamarApi } from "@/components/chamarApi";

export default function AcessoTimeline({ operadorId, acesso }: { operadorId: string; acesso: boolean }) {
  const router = useRouter();
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function alternar() {
    setOcupado(true);
    const r = await chamarApi(`/api/membros/${operadorId}/timeline`, "PATCH", { acesso: !acesso });
    setOcupado(false);
    if (!r.ok) return setErro(r.erro);
    router.refresh();
  }

  return (
    <div className="flex items-center gap-2">
      {erro ? <span className="text-xs text-red-300">{erro}</span> : null}
      <button
        type="button"
        role="switch"
        aria-checked={acesso}
        disabled={ocupado}
        onClick={alternar}
        className={`rounded-lg border px-3 py-1 text-xs font-semibold ${acesso ? "border-marca-600 text-marca-300" : "border-slate-700 text-slate-400"}`}
      >
        {acesso ? "Pode ver a timeline" : "Sem acesso à timeline"}
      </button>
    </div>
  );
}
