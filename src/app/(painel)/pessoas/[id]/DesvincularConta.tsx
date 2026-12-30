"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { chamarApi } from "@/components/chamarApi";

/** ADMIN: tira a conta desta pessoa (vínculo errado da unificação automática). */
export default function DesvincularConta({ contaId }: { contaId: string }) {
  const router = useRouter();
  const [erro, setErro] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState(false);

  async function desvincular() {
    const r = await chamarApi(`/api/contas/${contaId}/vinculo`, "POST", { pessoaId: null });
    if (!r.ok) return setErro(r.erro);
    router.refresh();
  }

  if (erro) return <span className="text-xs text-red-300">{erro}</span>;
  return confirmando ? (
    <span className="flex items-center gap-1 text-xs">
      <button type="button" onClick={desvincular} className="rounded-md border border-red-700 px-2 py-0.5 text-red-200">Confirmar</button>
      <button type="button" onClick={() => setConfirmando(false)} className="rounded-md border border-slate-700 px-2 py-0.5 text-slate-300">Cancelar</button>
    </span>
  ) : (
    <button type="button" onClick={() => setConfirmando(true)} className="text-xs text-slate-500 hover:text-red-300">Desvincular</button>
  );
}
