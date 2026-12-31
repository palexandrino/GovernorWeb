/**
 * Peças visuais do score de risco e das detecções (server components).
 */
import type { Faixa, Risco } from "@/lib/risco/score";
import { Selo } from "./ui";

const COR_FAIXA: Record<Faixa, string> = {
  CRITICO: "border-red-800/70 bg-red-950/60 text-red-300",
  ALTO: "border-orange-800/70 bg-orange-950/60 text-orange-300",
  MEDIO: "border-amber-800/70 bg-amber-950/60 text-amber-300",
  BAIXO: "border-slate-700 bg-slate-800/60 text-slate-400",
};
const ROTULO_FAIXA: Record<Faixa, string> = { CRITICO: "Crítico", ALTO: "Alto", MEDIO: "Médio", BAIXO: "Baixo" };

export function SeloRisco({ risco }: { risco: Risco }) {
  const titulo = risco.fatores.length ? risco.fatores.map((f) => `${f.rotulo} +${f.pontos}`).join(" · ") : "Sem fatores de risco";
  return (
    <Selo classe={COR_FAIXA[risco.faixa]} titulo={titulo}>
      <span className="tabular-nums">{risco.score}</span> · {ROTULO_FAIXA[risco.faixa]}
    </Selo>
  );
}

/** Painel do score: número grande, faixa e o que somou cada fator. */
export function PainelRisco({ risco }: { risco: Risco }) {
  return (
    <div className="flex flex-wrap items-start gap-6">
      <div className="text-center">
        <p className={`text-4xl font-bold tabular-nums ${risco.faixa === "CRITICO" ? "text-red-300" : risco.faixa === "ALTO" ? "text-orange-300" : risco.faixa === "MEDIO" ? "text-amber-300" : "text-slate-300"}`}>{risco.score}</p>
        <p className="text-[11px] uppercase tracking-wider text-slate-500">de 100 · {ROTULO_FAIXA[risco.faixa]}</p>
      </div>
      {risco.fatores.length === 0 ? (
        <p className="text-sm text-slate-400">Nenhum fator de risco: sem role privilegiada, sem constatação aberta e sem detecção nos últimos 30 dias.</p>
      ) : (
        <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
          {risco.fatores.map((f) => (
            <li key={f.rotulo} className="flex items-baseline justify-between gap-3 border-b border-slate-800/70 pb-1.5 last:border-0">
              <span className="min-w-0">
                <span className="block text-slate-200">{f.rotulo}</span>
                <span className="block text-xs text-slate-500">{f.detalhe}</span>
              </span>
              <span className="tabular-nums text-slate-300">+{f.pontos}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const COR_ESTADO: Record<string, string> = {
  ABERTA: "border-orange-800/70 bg-orange-950/60 text-orange-300",
  RECONHECIDA: "border-sky-800/70 bg-sky-950/60 text-sky-300",
  FALSO_POSITIVO: "border-slate-700 bg-slate-800/60 text-slate-400",
};
export const ROTULO_ESTADO: Record<string, string> = { ABERTA: "Aberta", RECONHECIDA: "Reconhecida", FALSO_POSITIVO: "Falso positivo" };
const MAPA_COR_ESTADO = new Map(Object.entries(COR_ESTADO));
const MAPA_ROTULO_ESTADO = new Map(Object.entries(ROTULO_ESTADO));

export function SeloEstadoDeteccao({ estado }: { estado: string }) {
  return <Selo classe={MAPA_COR_ESTADO.get(estado)}>{MAPA_ROTULO_ESTADO.get(estado) ?? estado}</Selo>;
}

/** Rótulos legíveis para os campos da evidência (o resto é omitido da tela). */
const ROTULO_EVIDENCIA: Record<string, string> = {
  paisAnterior: "País anterior",
  paisAtual: "País atual",
  minutos: "Intervalo (min)",
  ipAtual: "IP",
  aplicativo: "Aplicativo",
  ocorrencias: "Ocorrências",
  falhas: "Senhas erradas",
  janelaMinutos: "Janela (min)",
  ipSucesso: "IP do sucesso",
  paisSucesso: "País do sucesso",
  ipsFalha: "IPs das falhas",
  ip: "IP",
  pais: "País",
  ator: "Quem fez",
  alvo: "Alvo",
  papel: "Role",
  permissoesAltas: "Permissões altas",
  permissoes: "Texto da concessão",
  consentimentoAdmin: "Consentimento de admin",
};

export function Evidencia({ detalhes }: { detalhes: unknown }) {
  if (!detalhes || typeof detalhes !== "object") return null;
  const itens = Object.entries(detalhes as Record<string, unknown>).flatMap(([k, v]) => {
    const rotulo = new Map(Object.entries(ROTULO_EVIDENCIA)).get(k);
    if (!rotulo || v === null || v === undefined || v === "") return [];
    const texto = typeof v === "boolean" ? (v ? "sim" : "não") : String(v);
    return [[rotulo, texto.length > 160 ? `${texto.slice(0, 160)}…` : texto] as const];
  });
  if (itens.length === 0) return null;
  return (
    <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-slate-500">
      {itens.map(([r, t]) => (
        <div key={r} className="flex gap-1">
          <dt>{r}:</dt>
          <dd className="text-slate-300">{t}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Rótulos dos detalhes de uma mudança (drift). */
const ROTULO_DETALHE_MUDANCA = new Map(Object.entries({
  papel: "Role",
  escopo: "Escopo",
  atribuicao: "Atribuição",
  tipoConta: "Tipo de conta",
  tipoCredencial: "Tipo de credencial",
  nomeCredencial: "Nome da credencial",
  aplicativoNovo: "Aplicativo novo",
  expiraEm: "Expira em",
}));

export function DetalhesMudanca({ detalhes }: { detalhes: unknown }) {
  if (!detalhes || typeof detalhes !== "object") return null;
  const itens = Object.entries(detalhes as Record<string, unknown>).flatMap(([k, v]) => {
    const rotulo = ROTULO_DETALHE_MUDANCA.get(k);
    if (!rotulo || v === null || v === undefined || v === "") return [];
    const texto = typeof v === "boolean" ? (v ? "sim" : "não") : k === "expiraEm" && typeof v === "string" ? v.slice(0, 10) : String(v);
    return [[rotulo, texto.length > 120 ? `${texto.slice(0, 120)}…` : texto] as const];
  });
  if (itens.length === 0) return null;
  return (
    <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-slate-500">
      {itens.map(([r, t]) => (
        <div key={r} className="flex gap-1">
          <dt>{r}:</dt>
          <dd className="text-slate-300">{t}</dd>
        </div>
      ))}
    </dl>
  );
}
