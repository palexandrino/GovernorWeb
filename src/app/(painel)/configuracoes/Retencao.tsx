"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { chamarApi } from "@/components/chamarApi";

export default function Retencao({ dias }: { dias: number }) {
  const router = useRouter();
  const [valor, setValor] = useState(dias);
  const [mensagem, setMensagem] = useState<string | null>(null);

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    const r = await chamarApi("/api/organizacao/retencao", "PATCH", { dias: valor });
    setMensagem(r.ok ? "Retenção atualizada. Eventos mais antigos saem na próxima coleta." : r.erro);
    if (r.ok) router.refresh();
  }

  return (
    <form onSubmit={salvar} className="flex flex-wrap items-end gap-3">
      <label className="text-xs text-slate-400">
        Dias de retenção
        <input type="number" min={7} max={3650} required value={valor} onChange={(e) => setValor(Number(e.target.value))} className="mt-1 block w-32 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100" />
      </label>
      <button className="rounded-lg bg-marca-600 px-4 py-2 text-sm font-semibold text-white hover:bg-marca-500">Salvar</button>
      {mensagem ? <p role="status" className="w-full text-xs text-slate-400">{mensagem}</p> : null}
    </form>
  );
}
