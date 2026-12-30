/**
 * Peças visuais comuns das telas do painel (server components).
 */
import type { ReactNode } from "react";

export const CORES_SEVERIDADE: Record<string, string> = {
  CRITICA: "border-red-800/70 bg-red-950/60 text-red-300",
  ALTA: "border-orange-800/70 bg-orange-950/60 text-orange-300",
  MEDIA: "border-amber-800/70 bg-amber-950/60 text-amber-300",
  BAIXA: "border-slate-700 bg-slate-800/60 text-slate-300",
};
export const ROTULO_SEVERIDADE: Record<string, string> = { CRITICA: "Crítica", ALTA: "Alta", MEDIA: "Média", BAIXA: "Baixa" };
export const ROTULO_CONECTOR: Record<string, string> = { MICROSOFT: "Microsoft", GOOGLE: "Google Workspace", AZURE_DEVOPS: "Azure DevOps", AD_ONPREM: "AD local" };

export function Selo({ children, classe = "border-slate-700 bg-slate-800/60 text-slate-300", titulo }: { children: ReactNode; classe?: string; titulo?: string }) {
  return (
    <span title={titulo} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-semibold ${classe}`}>
      {children}
    </span>
  );
}

const MAPA_CORES = new Map(Object.entries(CORES_SEVERIDADE));
const MAPA_ROTULOS = new Map(Object.entries(ROTULO_SEVERIDADE));

export function SeloSeveridade({ valor }: { valor: string }) {
  return <Selo classe={MAPA_CORES.get(valor)}>{MAPA_ROTULOS.get(valor) ?? valor}</Selo>;
}

export function Cartao({ titulo, children, acao, className = "" }: { titulo?: ReactNode; children: ReactNode; acao?: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-slate-800 bg-slate-900/60 ${className}`}>
      {titulo ? (
        <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-5 py-3">
          <h2 className="text-sm font-semibold text-white">{titulo}</h2>
          {acao}
        </div>
      ) : null}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function Cabecalho({ titulo, descricao, acao }: { titulo: string; descricao?: string; acao?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-bold text-white">{titulo}</h1>
        {descricao ? <p className="mt-1 max-w-3xl text-sm text-slate-400">{descricao}</p> : null}
      </div>
      {acao}
    </div>
  );
}

export function Vazio({ children }: { children: ReactNode }) {
  return <p className="py-8 text-center text-sm text-slate-500">{children}</p>;
}

export function data(valor: Date | string | null | undefined): string {
  if (!valor) return "—";
  return new Date(valor).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

export function dataHora(valor: Date | string | null | undefined): string {
  if (!valor) return "—";
  return new Date(valor).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
}

export function SeloMfa({ registrado, resistente }: { registrado: boolean | null; resistente: boolean | null }) {
  if (registrado === null) return <Selo titulo="A fonte não informou (licença ou permissão ausente)">MFA ?</Selo>;
  if (!registrado) return <Selo classe={MAPA_CORES.get("CRITICA")}>Sem MFA</Selo>;
  if (resistente) return <Selo classe="border-emerald-800/70 bg-emerald-950/60 text-emerald-300">MFA forte</Selo>;
  return <Selo classe="border-sky-800/70 bg-sky-950/60 text-sky-300">MFA</Selo>;
}
