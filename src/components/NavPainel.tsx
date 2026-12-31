"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const ITENS = [
  { href: "/", rotulo: "Visão geral" },
  { href: "/pessoas", rotulo: "Pessoas" },
  { href: "/postura", rotulo: "Postura" },
  { href: "/deteccoes", rotulo: "Detecções" },
  { href: "/mudancas", rotulo: "Mudanças" },
  { href: "/revisoes", rotulo: "Revisões" },
  { href: "/aplicativos", rotulo: "Aplicativos" },
  { href: "/dispositivos", rotulo: "Devices" },
  { href: "/conectores", rotulo: "Conectores" },
];

export default function NavPainel({ admin }: { admin: boolean }) {
  const caminho = usePathname() ?? "/";
  const itens = admin ? [...ITENS, { href: "/configuracoes", rotulo: "Configurações" }] : ITENS;
  return (
    <nav aria-label="Navegação principal" className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-6">
      {itens.map((i) => {
        const ativo = i.href === "/" ? caminho === "/" : caminho.startsWith(i.href);
        return (
          <Link
            key={i.href}
            href={i.href}
            aria-current={ativo ? "page" : undefined}
            className={`whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition-colors ${ativo ? "border-marca-400 text-white" : "border-transparent text-slate-400 hover:text-white"}`}
          >
            {i.rotulo}
          </Link>
        );
      })}
    </nav>
  );
}
