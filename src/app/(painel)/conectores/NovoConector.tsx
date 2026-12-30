"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { chamarApi } from "@/components/chamarApi";

const campo = "w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-marca-500 focus:outline-none";

export default function NovoConector() {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [tipo, setTipo] = useState<"MICROSOFT" | "GOOGLE" | "AZURE_DEVOPS">("MICROSOFT");
  const [organizacao, setOrganizacao] = useState("");
  const [nome, setNome] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [dominio, setDominio] = useState("");
  const [adminDelegado, setAdminDelegado] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    setEnviando(true);
    setErro(null);
    const r = await chamarApi("/api/conectores", "POST", tipo === "MICROSOFT" ? { tipo, nome, tenantId } : tipo === "AZURE_DEVOPS" ? { tipo, nome, organizacao, tenantId } : { tipo, nome, dominio, adminDelegado });
    setEnviando(false);
    if (!r.ok) return setErro(r.erro);
    setAberto(false);
    setNome("");
    setTenantId("");
    setDominio("");
    setAdminDelegado("");
    setOrganizacao("");
    router.refresh();
  }

  if (!aberto) {
    return (
      <button type="button" onClick={() => setAberto(true)} className="rounded-xl bg-marca-600 px-4 py-2 text-sm font-semibold text-white hover:bg-marca-500">
        + Novo conector
      </button>
    );
  }

  return (
    <form onSubmit={salvar} className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="flex gap-2" role="radiogroup" aria-label="Tipo de fonte">
        {(["MICROSOFT", "GOOGLE", "AZURE_DEVOPS"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={tipo === t}
            onClick={() => setTipo(t)}
            className={`rounded-lg border px-3 py-1.5 text-sm ${tipo === t ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}
          >
            {t === "MICROSOFT" ? "Microsoft (Entra ID e M365)" : t === "GOOGLE" ? "Google Workspace" : "Azure DevOps"}
          </button>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-xs text-slate-400">
          Nome
          <input required maxLength={200} value={nome} onChange={(e) => setNome(e.target.value)} className={`${campo} mt-1`} />
        </label>
        {tipo === "AZURE_DEVOPS" ? (
          <>
            <label className="text-xs text-slate-400">
              Organização (o que vem depois de dev.azure.com/)
              <input required maxLength={50} value={organizacao} onChange={(e) => setOrganizacao(e.target.value)} placeholder="minha-organizacao" className={`${campo} mt-1 font-mono`} />
            </label>
            <label className="text-xs text-slate-400 md:col-span-2">
              ID do tenant do Entra ID ligado à organização (GUID)
              <input required value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" className={`${campo} mt-1 font-mono`} />
            </label>
          </>
        ) : tipo === "MICROSOFT" ? (
          <label className="text-xs text-slate-400">
            ID do tenant (GUID)
            <input required value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" className={`${campo} mt-1 font-mono`} />
          </label>
        ) : (
          <>
            <label className="text-xs text-slate-400">
              Domínio principal
              <input required value={dominio} onChange={(e) => setDominio(e.target.value)} placeholder="exemplo.com.br" className={`${campo} mt-1`} />
            </label>
            <label className="text-xs text-slate-400 md:col-span-2">
              E-mail do administrador delegado (usado só para ler o diretório)
              <input required type="email" value={adminDelegado} onChange={(e) => setAdminDelegado(e.target.value)} className={`${campo} mt-1`} />
            </label>
          </>
        )}
      </div>
      <p className="text-xs text-slate-500">
        {tipo === "AZURE_DEVOPS"
          ? "Usa o mesmo app multi-tenant do conector Microsoft, sem PAT. Em Organization settings > Users, adicione o service principal do app com nível de acesso Stakeholder, nunca como administrador da coleção (ver docs/permissions.md)."
          : tipo === "MICROSOFT"
          ? "Depois de salvar, um administrador do tenant aprova o consentimento do app do GovernorWeb (link no cartão do conector). As permissões pedidas estão em docs/permissions.md."
          : "No Admin Console do Google, autorize a service account do GovernorWeb em Delegação em todo o domínio, só com os escopos de leitura listados em docs/permissions.md."}
      </p>
      {erro ? <p role="alert" className="rounded-lg border border-red-800/60 bg-red-950/40 p-3 text-sm text-red-200">{erro}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={enviando} className="rounded-lg bg-marca-600 px-4 py-2 text-sm font-semibold text-white hover:bg-marca-500 disabled:opacity-60">
          {enviando ? "Salvando…" : "Salvar"}
        </button>
        <button type="button" onClick={() => setAberto(false)} className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300">
          Cancelar
        </button>
      </div>
    </form>
  );
}
