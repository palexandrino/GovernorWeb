"use client";

import { signIn } from "next-auth/react";
import { useState } from "react";

interface Props {
  entra: boolean;
  google: boolean;
}

// Só aceita destino interno, nunca outro domínio (open redirect).
function destinoSeguro(): string {
  const bruto = new URLSearchParams(window.location.search).get("callbackUrl") ?? "/";
  return bruto.startsWith("/") && !bruto.startsWith("//") && !bruto.startsWith("/\\") ? bruto : "/";
}

export default function BotoesLogin({ entra, google }: Props) {
  const [carregando, setCarregando] = useState<string | null>(null);

  const entrar = (provedor: string) => {
    setCarregando(provedor);
    void signIn(provedor, { callbackUrl: destinoSeguro() });
  };

  const classeBotao =
    "flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-medium text-slate-100 transition-colors hover:border-marca-500 hover:text-white disabled:opacity-60";

  return (
    <div className="space-y-3">
      {entra ? (
        <button type="button" className={classeBotao} disabled={carregando !== null} onClick={() => entrar("azure-ad")}>
          {carregando === "azure-ad" ? "Redirecionando…" : "Entrar com Microsoft Entra ID"}
        </button>
      ) : null}
      {google ? (
        <button type="button" className={classeBotao} disabled={carregando !== null} onClick={() => entrar("google")}>
          {carregando === "google" ? "Redirecionando…" : "Entrar com Google Workspace"}
        </button>
      ) : null}
      {!entra && !google ? (
        <p className="rounded-lg border border-amber-700/50 bg-amber-950/30 p-3 text-sm text-amber-200">
          Nenhum provedor de login configurado. Preencha ENTRA_* ou GOOGLE_* no ambiente.
        </p>
      ) : null}
    </div>
  );
}
