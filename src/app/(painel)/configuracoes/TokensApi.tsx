"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { chamarApi } from "@/components/chamarApi";

export interface TokenListado {
  id: string;
  nome: string;
  prefixo: string;
  criadoPor: string;
  criadoEm: string;
  expiraEm: string;
  ultimoUsoEm: string | null;
  situacao: "ATIVO" | "VENCIDO" | "REVOGADO";
}

const ROTULO = new Map([
  ["ATIVO", "border-emerald-800/70 bg-emerald-950/60 text-emerald-300"],
  ["VENCIDO", "border-amber-800/70 bg-amber-950/60 text-amber-300"],
  ["REVOGADO", "border-slate-700 bg-slate-800/60 text-slate-400"],
]);
const NOME_SITUACAO = new Map([["ATIVO", "Ativo"], ["VENCIDO", "Vencido"], ["REVOGADO", "Revogado"]]);
const data = (iso: string | null) => (iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "nunca");

export default function TokensApi({ tokens }: { tokens: TokenListado[] }) {
  const router = useRouter();
  const [nome, setNome] = useState("GRCWeb");
  const [validade, setValidade] = useState(90);
  const [novo, setNovo] = useState<{ token: string; prefixo: string } | null>(null);
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);

  async function criar(e: React.FormEvent) {
    e.preventDefault();
    setMensagem(null);
    const r = await chamarApi("/api/organizacao/tokens", "POST", { nome, validadeDias: validade });
    if (!r.ok) return setMensagem(r.erro);
    const dados = r.dados as { token: string; prefixo: string };
    setNovo({ token: dados.token, prefixo: dados.prefixo });
    setCopiado(false);
    router.refresh();
  }

  async function revogar(t: TokenListado) {
    if (!window.confirm(`Revogar o token ${t.prefixo} (${t.nome})? Quem usa este token perde o acesso na hora.`)) return;
    const r = await chamarApi(`/api/organizacao/tokens/${t.id}`, "DELETE");
    setMensagem(r.ok ? `Token ${t.prefixo} revogado.` : r.erro);
    if (r.ok) router.refresh();
  }

  async function copiar() {
    if (!novo) return;
    await navigator.clipboard.writeText(novo.token).then(() => setCopiado(true), () => setCopiado(false));
  }

  return (
    <div className="space-y-4">
      {novo ? (
        <div role="alert" className="rounded-lg border border-amber-800/70 bg-amber-950/40 p-3">
          <p className="text-sm font-semibold text-amber-200">Copie o token agora. Ele não aparece de novo.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="break-all rounded bg-slate-950 px-2 py-1 text-xs text-slate-100">{novo.token}</code>
            <button type="button" onClick={copiar} className="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-200 hover:bg-slate-800">
              {copiado ? "Copiado" : "Copiar"}
            </button>
            <button type="button" onClick={() => setNovo(null)} className="text-xs text-slate-400 underline">
              Já guardei
            </button>
          </div>
          <p className="mt-2 text-xs text-amber-200/80">No GRCWeb: Configurações → Integração com o GovernorWeb. Guarde como segredo: quem tiver o token lê as métricas desta organização.</p>
        </div>
      ) : null}

      <form onSubmit={criar} className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-slate-400">
          Nome
          <input value={nome} onChange={(e) => setNome(e.target.value)} required maxLength={80} className="mt-1 block w-48 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100" />
        </label>
        <label className="text-xs text-slate-400">
          Validade
          <select value={validade} onChange={(e) => setValidade(Number(e.target.value))} className="mt-1 block rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100">
            <option value={30}>30 dias</option>
            <option value={90}>90 dias</option>
            <option value={180}>180 dias</option>
            <option value={365}>1 ano</option>
          </select>
        </label>
        <button className="rounded-lg bg-marca-600 px-4 py-2 text-sm font-semibold text-white hover:bg-marca-500">Criar token</button>
      </form>
      {mensagem ? <p role="status" className="text-xs text-slate-400">{mensagem}</p> : null}

      {tokens.length === 0 ? (
        <p className="text-xs text-slate-500">Nenhum token criado.</p>
      ) : (
        <ul className="divide-y divide-slate-800">
          {tokens.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <div>
                <p className="text-sm text-slate-100">
                  {t.nome} <code className="ml-1 text-xs text-slate-400">{t.prefixo}…</code>
                </p>
                <p className="text-xs text-slate-500">
                  Criado por {t.criadoPor} em {data(t.criadoEm)} · vence em {data(t.expiraEm)} · último uso: {data(t.ultimoUsoEm)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className={`rounded-full border px-2 py-0.5 text-xs ${ROTULO.get(t.situacao) ?? ""}`}>{NOME_SITUACAO.get(t.situacao) ?? t.situacao}</span>
                {t.situacao === "ATIVO" ? (
                  <button type="button" onClick={() => revogar(t)} className="rounded-lg border border-red-900/70 px-3 py-1 text-xs text-red-300 hover:bg-red-950/50">
                    Revogar
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
