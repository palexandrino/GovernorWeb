"use client";

import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

interface Opcao {
  id: string;
  nome: string;
  papel: string;
}

export default function ListaOrganizacoes({ opcoes }: { opcoes: Opcao[] }) {
  const { update } = useSession();
  const router = useRouter();
  const [carregando, setCarregando] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  async function selecionar(id: string) {
    setCarregando(id);
    setErro(null);
    const sessao = await update({ acao: "selecionarOrganizacao", organizacaoId: id });
    setCarregando(null);
    if (sessao?.operador?.organizacaoId === id) {
      router.replace("/");
      router.refresh();
      return;
    }
    setErro("Não foi possível abrir esta organização. Seu acesso pode ter sido removido.");
  }

  return (
    <div className="mt-6 space-y-2">
      {opcoes.map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={() => selecionar(o.id)}
          disabled={carregando !== null}
          className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-slate-950 px-4 py-3 text-left text-sm text-slate-100 transition-colors hover:border-marca-500 disabled:opacity-60"
        >
          <span className="font-medium">{o.nome}</span>
          <span className="rounded-md border border-slate-700 px-2 py-0.5 text-xs text-slate-400">
            {carregando === o.id ? "Abrindo…" : o.papel === "ADMIN" ? "Admin" : "Leitor"}
          </span>
        </button>
      ))}
      {erro ? (
        <p role="alert" className="rounded-lg border border-red-800/60 bg-red-950/40 p-3 text-sm text-red-200">
          {erro}
        </p>
      ) : null}
    </div>
  );
}
