/**
 * Revisão de acesso (M5): escopos, rótulos e a conferência da revogação depois da coleta.
 * Revogar é recomendação: o GovernorWeb não escreve no tenant. Quem executa é o processo do
 * cliente; a coleta seguinte mostra se o acesso saiu.
 */

export const ESCOPOS = ["PRIVILEGIADAS", "CONVIDADOS", "CONECTOR", "INATIVAS_90D"] as const;
export type EscopoRevisao = (typeof ESCOPOS)[number];

export const ROTULO_ESCOPO: Readonly<Record<EscopoRevisao, string>> = {
  PRIVILEGIADAS: "Contas com role privilegiada",
  CONVIDADOS: "Convidados (B2B e externos)",
  CONECTOR: "Todas as contas de um conector",
  INATIVAS_90D: "Contas habilitadas sem login há 90 dias",
};

export const DECISOES = ["PENDENTE", "MANTER", "REVOGAR", "SEM_DECISAO"] as const;
export type DecisaoRevisao = (typeof DECISOES)[number];

export const ROTULO_DECISAO: Readonly<Record<DecisaoRevisao, string>> = {
  PENDENTE: "Pendente",
  MANTER: "Manter",
  REVOGAR: "Revogar",
  SEM_DECISAO: "Sem decisão",
};

export interface PapelFoto {
  papel: string;
  escopo: string;
  atribuicao: string;
  id: string;
}

/** Lê a foto das roles gravada pelo banco, descartando o que não tiver o formato esperado. */
export function lerPapeisFoto(json: unknown): PapelFoto[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((p) => {
    if (!p || typeof p !== "object") return [];
    const r = p as Record<string, unknown>;
    return typeof r.id === "string" && typeof r.papel === "string"
      ? [{ id: r.id, papel: r.papel, escopo: typeof r.escopo === "string" ? r.escopo : "/", atribuicao: typeof r.atribuicao === "string" ? r.atribuicao : "ATIVA" }]
      : [];
  });
}

export interface ContaAtual {
  removida: boolean;
  habilitada: boolean | null;
  /** Roles privilegiadas atuais: `id|escopo` (ativa ou elegível: as duas dão acesso). */
  papeis: ReadonlySet<string>;
}

export type SituacaoRevogacao = "APLICADA" | "PENDENTE" | "INDETERMINADA";

/**
 * A revogação já aparece na coleta? Conta removida da fonte ou desabilitada conta como aplicada em
 * qualquer escopo. No escopo de privilegiadas, basta perder as roles da foto; com a foto cortada
 * (mais de 30 roles), só sem nenhuma role privilegiada. Conta que nem existe mais no GovernorWeb
 * (o conector foi removido) é indeterminada: não há coleta para afirmar nada.
 */
export function situacaoRevogacao(escopo: string, foto: readonly PapelFoto[], atual: ContaAtual | undefined, fotoTruncada = false): SituacaoRevogacao {
  if (!atual) return "INDETERMINADA";
  if (atual.removida || atual.habilitada === false) return "APLICADA";
  if (escopo === "PRIVILEGIADAS") {
    if (fotoTruncada) return atual.papeis.size === 0 ? "APLICADA" : "PENDENTE";
    // Trocar a ativa por elegível não revoga: a pessoa ainda ativa a role quando quiser.
    const algumaFica = foto.some((p) => atual.papeis.has(`${p.id}|${p.escopo}`));
    return algumaFica ? "PENDENTE" : "APLICADA";
  }
  return "PENDENTE";
}
