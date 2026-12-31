import { Selo, dataHora } from "@/components/ui";

type Resumo = {
  contas?: number;
  eventosNovos?: number;
  constatacoesAbertas?: number;
  avisos?: string;
  duracaoSegundos?: number;
  teste?: boolean;
  verificado?: string;
};

export interface ColetaResumida {
  id: string;
  estado: string;
  modo: string;
  origem?: string;
  criadaEm: Date;
  concluidaEm: Date | null;
  erro: string | null;
  resumo: unknown;
}

const CLASSE_ESTADO: Record<string, string> = {
  CONCLUIDA: "border-emerald-800/70 bg-emerald-950/60 text-emerald-300",
  FALHOU: "border-red-800/70 bg-red-950/60 text-red-300",
};

/**
 * Lista de coletas de um conector. O texto do erro aparece só para ADMIN; o LEITOR
 * vê apenas que a coleta falhou (o erro pode citar tenant, domínio ou permissão).
 */
export default function ListaColetas({ coletas, admin }: { coletas: ColetaResumida[]; admin: boolean }) {
  if (coletas.length === 0) return <p className="text-sm text-slate-500">Nenhuma coleta ainda.</p>;
  return (
    <ul className="space-y-1.5 text-xs">
      {coletas.map((k) => {
        const r = (k.resumo ?? {}) as Resumo;
        const teste = k.modo === "TESTE";
        return (
          <li key={k.id} className="rounded-md border border-slate-800 px-3 py-2">
            <span className="text-slate-300">{dataHora(k.criadaEm)}</span>{" "}
            {teste ? <Selo>Teste de acesso</Selo> : null} {k.origem === "AGENDADA" ? <Selo>Agendada</Selo> : null} <Selo classe={CLASSE_ESTADO[k.estado]}>{k.estado}</Selo>
            {k.estado === "CONCLUIDA" && teste ? <span className="ml-2 text-slate-400">{r.verificado ?? "acesso confirmado"} · {r.duracaoSegundos ?? 0}s</span> : null}
            {k.estado === "CONCLUIDA" && !teste ? (
              <span className="ml-2 text-slate-400">
                {r.contas ?? 0} contas · {r.eventosNovos ?? 0} eventos novos · {r.constatacoesAbertas ?? 0} constatações · {r.duracaoSegundos ?? 0}s
              </span>
            ) : null}
            {k.erro ? <span className="ml-2 text-red-300">{admin ? k.erro : "falhou (detalhes visíveis para Admin)"}</span> : null}
            {r.avisos ? <p className="mt-1 text-amber-300/80">Avisos: {r.avisos}</p> : null}
          </li>
        );
      })}
    </ul>
  );
}
