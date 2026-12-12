"use client";

import { signOut } from "next-auth/react";

export default function MenuOperador({ nome, papel }: { nome: string; papel: string }) {
  const iniciais = nome
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");

  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2">
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-marca-600 text-xs font-bold text-white">
        {iniciais || "?"}
      </span>
      <div className="hidden text-left sm:block">
        <p className="text-sm font-medium text-slate-100">{nome}</p>
        <p className="text-xs text-slate-500">{papel === "ADMIN" ? "Administrador" : "Leitor"}</p>
      </div>
      <button
        type="button"
        onClick={() => signOut({ callbackUrl: "/login" })}
        className="ml-2 rounded-md border border-slate-800 px-2 py-1 text-xs text-slate-400 transition-colors hover:border-slate-600 hover:text-white"
      >
        Sair
      </button>
    </div>
  );
}
