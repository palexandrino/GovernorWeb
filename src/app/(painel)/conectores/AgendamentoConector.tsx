"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { chamarApi } from "@/components/chamarApi";
import { INTERVALOS_AGENDAMENTO, ROTULO_INTERVALO } from "@/lib/coleta/agendamento";

/** Escolha da coleta automática (ADMIN). As coletas agendadas saem em nome de quem salvou. */
export default function AgendamentoConector({ id, atual }: { id: string; atual: number | null }) {
  const router = useRouter();
  const [valor, setValor] = useState(atual === null ? "" : String(atual));
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function salvar(novo: string) {
    setValor(novo);
    setOcupado(true);
    const r = await chamarApi(`/api/conectores/${id}`, "PATCH", { agendamentoHoras: novo === "" ? null : Number(novo) });
    setOcupado(false);
    setMensagem(r.ok ? (novo === "" ? "Coleta manual." : "Agendamento salvo em seu nome.") : r.erro);
    if (!r.ok) setValor(atual === null ? "" : String(atual));
    router.refresh();
  }

  return (
    <label className="flex flex-wrap items-center gap-2 text-sm text-slate-400">
      Coleta automática:
      <select
        value={valor}
        disabled={ocupado}
        onChange={(e) => void salvar(e.target.value)}
        className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 disabled:opacity-60"
      >
        <option value="">Manual</option>
        {INTERVALOS_AGENDAMENTO.map((h) => (
          // eslint-disable-next-line security/detect-object-injection -- h vem da lista fixa de intervalos
          <option key={h} value={h}>{ROTULO_INTERVALO[h]}</option>
        ))}
      </select>
      {mensagem ? <span role="status" className="text-xs text-slate-500">{mensagem}</span> : null}
    </label>
  );
}
