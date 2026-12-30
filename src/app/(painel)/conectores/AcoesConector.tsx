"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { chamarApi } from "@/components/chamarApi";

export default function AcoesConector({ id, nome }: { id: string; nome: string }) {
  const router = useRouter();
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  async function coletar() {
    setOcupado(true);
    const r = await chamarApi(`/api/conectores/${id}/coletas`, "POST");
    setOcupado(false);
    setMensagem(r.ok ? "Coleta na fila. O processo coletor executa em instantes." : r.erro);
    router.refresh();
  }

  // Só valida token e consentimento (uma leitura mínima), sem gravar contas nem eventos.
  async function testar() {
    setOcupado(true);
    const r = await chamarApi(`/api/conectores/${id}/coletas`, "POST", { modo: "TESTE" });
    setOcupado(false);
    setMensagem(r.ok ? "Teste de acesso na fila. O resultado aparece no histórico em instantes." : r.erro);
    router.refresh();
  }

  async function remover() {
    setOcupado(true);
    const r = await chamarApi(`/api/conectores/${id}`, "DELETE");
    setOcupado(false);
    if (!r.ok) return setMensagem(r.erro);
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {mensagem ? <span role="status" className="text-xs text-slate-400">{mensagem}</span> : null}
      <button type="button" disabled={ocupado} onClick={coletar} className="rounded-lg border border-marca-600 px-3 py-1 text-xs font-semibold text-marca-300 hover:bg-marca-600/20 disabled:opacity-60">
        Coletar agora
      </button>
      <button type="button" disabled={ocupado} onClick={testar} className="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-60">
        Testar acesso
      </button>
      {confirmando ? (
        <span className="flex items-center gap-1 text-xs text-red-300">
          Apagar “{nome}” e os dados coletados?
          <button type="button" disabled={ocupado} onClick={remover} className="rounded-md border border-red-700 px-2 py-0.5 text-red-200 hover:bg-red-900/40">Sim, remover</button>
          <button type="button" onClick={() => setConfirmando(false)} className="rounded-md border border-slate-700 px-2 py-0.5 text-slate-300">Não</button>
        </span>
      ) : (
        <button type="button" onClick={() => setConfirmando(true)} className="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-400 hover:text-red-300">
          Remover
        </button>
      )}
    </div>
  );
}
