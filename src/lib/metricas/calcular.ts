/**
 * Cálculo das métricas do catálogo para uma organização (dentro do contexto de RLS dela).
 *
 * Só agregados: contagens, percentuais e um booleano. Cada métrica leva a data do dado mais
 * antigo usado (coletadoEm), o escopo (organização e conectores) e o hash SHA-256 do snapshot,
 * calculado sobre o JSON canônico da métrica, para o consumidor guardar como evidência.
 */
import { createHash } from "node:crypto";
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import { situacaoAncora } from "@/lib/ancora/estado";
import { CATALOGO, VERSAO_CATALOGO, type DefinicaoMetrica } from "./catalogo";
import { calcularRiscos } from "@/lib/risco/calcular";
import { indicadoresRevisao } from "@/lib/revisao/consulta";

/** Conector com coleta concluída nas últimas 26 horas conta como coberto (diária com folga). */
export const JANELA_COBERTURA_MS = 26 * 3_600_000;

export interface ValorMetrica {
  codigo: string;
  valor: number;
  unidade: DefinicaoMetrica["unidade"];
  coletadoEm: string | null;
  escopo: { organizacaoId: string; conectores: string[] };
  /** true quando falta dado para afirmar o valor (sem coleta, MFA desconhecido…): o consumidor não deve tratar como conforme. */
  indeterminado: boolean;
  detalhe: Record<string, number | string | null>;
  hash: string;
}

export interface RespostaMetricas {
  versaoCatalogo: string;
  organizacaoId: string;
  geradoEm: string;
  conectores: { id: string; tipo: string; nome: string; ultimaColetaEm: string | null }[];
  metricas: ValorMetrica[];
}

/** JSON com chaves ordenadas em todos os níveis: a mesma métrica gera sempre o mesmo texto. */
export function jsonCanonico(valor: unknown): string {
  if (Array.isArray(valor)) return `[${valor.map(jsonCanonico).join(",")}]`;
  if (valor && typeof valor === "object") {
    const entradas = Object.entries(valor as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entradas.map(([k, v]) => `${JSON.stringify(k)}:${jsonCanonico(v)}`).join(",")}}`;
  }
  return JSON.stringify(valor ?? null);
}

export function hashMetrica(m: Omit<ValorMetrica, "hash">): string {
  return createHash("sha256").update(jsonCanonico({ versaoCatalogo: VERSAO_CATALOGO, ...m }), "utf8").digest("hex");
}

// Percentual com 2 casas, para baixo: 94,996% não pode virar 95,00% e passar num limiar ">= 95".
// Conta em inteiros antes de dividir: Math.floor(57/100*100*100) daria 56,99 por ponto flutuante.
const percentualParaBaixo = (parte: number, total: number) => Math.floor((parte * 10_000) / total) / 100;

export async function calcularMetricas(tx: TransacaoOrganizacao, organizacaoId: string, agora: Date = new Date()): Promise<RespostaMetricas> {
  // Conector desativado sai do escopo; pendente (nunca coletado) conta, e derruba a cobertura.
  const conectores = await tx.conector.findMany({ where: { estado: { not: "DESATIVADO" } }, select: { id: true, tipo: true, nome: true, ultimaColetaEm: true }, orderBy: { criadoEm: "asc" } });
  const coletados = conectores.map((c) => c.ultimaColetaEm).filter((d): d is Date => d !== null);
  // Dado mais antigo que entra nas métricas de postura: o conector coletado há mais tempo.
  const maisAntigo = coletados.length ? new Date(Math.min(...coletados.map((d) => d.getTime()))).toISOString() : null;
  const escopo = { organizacaoId, conectores: conectores.map((c) => c.id) };

  const abertas = await tx.constatacao.groupBy({ by: ["regra"], where: { resolvidaEm: null }, _count: { _all: true } });
  const porRegra = new Map(abertas.map((a) => [a.regra, a._count._all]));
  const criticas = await tx.constatacao.count({ where: { resolvidaEm: null, severidade: "CRITICA" } });

  const ativa = { removidaEm: null, habilitada: true } as const;
  const privilegio = { papeis: { some: { privilegiado: true, atribuicao: "ATIVA" } } } as const;
  const [comMfa, semMfa, mfaDesconhecido, privilegiadas, privilegiadasMfaDesconhecido, privilegiadasMfaForteDesconhecido] = await Promise.all([
    tx.conta.count({ where: { ...ativa, tipo: "USUARIO", mfaRegistrado: true } }),
    tx.conta.count({ where: { ...ativa, tipo: "USUARIO", mfaRegistrado: false } }),
    tx.conta.count({ where: { ...ativa, tipo: "USUARIO", mfaRegistrado: null } }),
    tx.conta.count({ where: { ...ativa, ...privilegio } }),
    // Azure DevOps nunca informa MFA (a autenticação é do Entra, que já entra pela própria conta): fica fora dos desconhecidos.
    tx.conta.count({ where: { ...ativa, ...privilegio, mfaRegistrado: null, conector: { tipo: { not: "AZURE_DEVOPS" } } } }),
    tx.conta.count({ where: { ...ativa, ...privilegio, mfaRegistrado: true, mfaResistentePhishing: null, conector: { tipo: { not: "AZURE_DEVOPS" } } } }),
  ]);
  const semColeta = maisAntigo === null;

  const cobertos = conectores.filter((c) => c.ultimaColetaEm && agora.getTime() - c.ultimaColetaEm.getTime() <= JANELA_COBERTURA_MS).length;

  // Integridade da trilha, como a tela a vê: cabeça e hash na última âncora registrada e exportação
  // em dia. Lê o próprio banco (não prova nada contra a role dona: a prova é a verificação externa).
  const ancora = await tx.auditoriaAncora.findFirst({ orderBy: [{ seq: "desc" }, { exportadaEm: "desc" }], select: { seq: true, hash: true } });
  const cabeca = await tx.registroAuditoria.findFirst({ orderBy: { seq: "desc" }, select: { seq: true } });
  const naSeqAncorada = ancora ? await tx.registroAuditoria.findFirst({ where: { seq: ancora.seq }, select: { hash: true } }) : null;
  const primeiroPendente = await tx.registroAuditoria.findFirst({ where: { seq: { gt: ancora?.seq ?? 0n } }, orderBy: { seq: "asc" }, select: { criadoEm: true } });
  const hex = (b: Uint8Array | null | undefined) => (b ? Buffer.from(b).toString("hex") : null);
  const situacao = situacaoAncora({
    cabecaSeq: cabeca?.seq ?? null,
    ancoraSeq: ancora?.seq ?? null,
    ancoraHash: hex(ancora?.hash),
    hashAtualNaSeqAncorada: hex(naSeqAncorada?.hash),
    primeiroPendenteEm: primeiroPendente?.criadoEm ?? null,
    agora,
  });
  const integra = situacao !== "ATRASADA" && situacao !== "DIVERGENTE";

  type Valor = { valor: number; detalhe: ValorMetrica["detalhe"]; coletadoEm: string | null; indeterminado: boolean };
  const valores = new Map<string, Valor>();
  // Sem nenhuma coleta, contar zero constatações não é evidência de nada (achado M4).
  for (const def of CATALOGO) {
    if (def.regra) valores.set(def.codigo, { valor: porRegra.get(def.regra) ?? 0, detalhe: { regra: def.regra }, coletadoEm: maisAntigo, indeterminado: semColeta });
  }
  // Admin com MFA desconhecido (sem Entra P1, Azure DevOps…) não pode virar "zero admins sem MFA".
  valores.set("identity.admins_without_mfa", { valor: porRegra.get("ADMIN_SEM_MFA") ?? 0, detalhe: { regra: "ADMIN_SEM_MFA", privilegiadasMfaDesconhecido }, coletadoEm: maisAntigo, indeterminado: semColeta || privilegiadasMfaDesconhecido > 0 });
  valores.set("identity.admins_without_phishing_resistant_mfa", {
    valor: porRegra.get("ADMIN_SEM_MFA_FORTE") ?? 0,
    detalhe: { regra: "ADMIN_SEM_MFA_FORTE", privilegiadasMfaDesconhecido, privilegiadasMetodoDesconhecido: privilegiadasMfaForteDesconhecido },
    coletadoEm: maisAntigo,
    indeterminado: semColeta || privilegiadasMfaDesconhecido + privilegiadasMfaForteDesconhecido > 0,
  });
  const conhecidas = comMfa + semMfa;
  valores.set("identity.mfa_coverage", {
    valor: conhecidas ? percentualParaBaixo(comMfa, conhecidas) : 0,
    detalhe: { comMfa, semMfa, desconhecidas: mfaDesconhecido },
    coletadoEm: maisAntigo,
    indeterminado: semColeta || conhecidas === 0,
  });
  valores.set("identity.privileged_accounts", { valor: privilegiadas, detalhe: {}, coletadoEm: maisAntigo, indeterminado: semColeta });
  valores.set("posture.critical_findings", { valor: criticas, detalhe: {}, coletadoEm: maisAntigo, indeterminado: semColeta });

  // Fase 1c: detecções e score de risco (contagens do banco, sem evidência nem pessoa).
  const [[pendentes], porSeveridade, riscos] = await Promise.all([
    tx.$queryRaw<{ n: bigint }[]>`SELECT deteccao_contagem_pendente(${new Date(agora.getTime() - 24 * 3_600_000)}) AS n`,
    tx.$queryRaw<{ severidade: string; n: bigint }[]>`SELECT severidade, sum(n)::bigint AS n FROM deteccao_contagem_por_pessoa(${new Date(agora.getTime() - 30 * 86_400_000)}) GROUP BY severidade`,
    calcularRiscos(tx, undefined, agora),
  ]);
  const altas = porSeveridade.filter((p) => p.severidade === "ALTA" || p.severidade === "CRITICA").reduce((s, p) => s + Number(p.n), 0);
  valores.set("threats.detections_untriaged_24h", { valor: Number(pendentes?.n ?? 0), detalhe: {}, coletadoEm: maisAntigo, indeterminado: semColeta });
  valores.set("threats.high_severity_detections_30d", { valor: altas, detalhe: { janelaDias: 30 }, coletadoEm: maisAntigo, indeterminado: semColeta });
  const concessoes = await tx.mudanca.count({ where: { tipo: "PRIVILEGIO_CONCEDIDO", detectadaEm: { gte: new Date(agora.getTime() - 30 * 86_400_000) } } });
  valores.set("identity.privileged_role_grants_30d", { valor: concessoes, detalhe: { janelaDias: 30 }, coletadoEm: maisAntigo, indeterminado: semColeta });
  const emRisco = [...riscos.values()].filter((r) => r.score >= 50);
  valores.set("identity.high_risk_people", { valor: emRisco.length, detalhe: { criticas: emRisco.filter((r) => r.faixa === "CRITICO").length }, coletadoEm: maisAntigo, indeterminado: semColeta });
  // Revisão de acesso (M5): data da última concluída e revogações que a coleta ainda mostra.
  const revisao = await indicadoresRevisao(tx);
  valores.set("access.days_since_last_review", {
    valor: revisao.ultimaConcluidaEm ? Math.floor((agora.getTime() - revisao.ultimaConcluidaEm.getTime()) / 86_400_000) : 0,
    detalhe: { ultimaConcluidaEm: revisao.ultimaConcluidaEm?.toISOString() ?? null, escopo: revisao.ultimaConcluidaEscopo, itens: revisao.ultimaConcluidaItens },
    coletadoEm: agora.toISOString(),
    indeterminado: revisao.ultimaConcluidaEm === null,
  });
  valores.set("access.revocations_not_applied", {
    valor: revisao.naoAplicadas,
    detalhe: { revogacoes: revisao.revogacoes, semColetaDaConta: revisao.indeterminadas },
    coletadoEm: maisAntigo,
    indeterminado: revisao.truncado || revisao.indeterminadas > 0 || (semColeta && revisao.revogacoes > 0),
  });
  valores.set("platform.collection_coverage", {
    valor: conectores.length ? percentualParaBaixo(cobertos, conectores.length) : 0,
    detalhe: { conectores: conectores.length, cobertos, janelaHoras: JANELA_COBERTURA_MS / 3_600_000 },
    coletadoEm: agora.toISOString(),
    indeterminado: conectores.length === 0,
  });
  valores.set("platform.audit_chain_integrity", { valor: integra ? 1 : 0, detalhe: { situacaoAncora: situacao }, coletadoEm: agora.toISOString(), indeterminado: false });

  const metricas = CATALOGO.map((def): ValorMetrica => {
    const v = valores.get(def.codigo) ?? { valor: 0, detalhe: {}, coletadoEm: null, indeterminado: true };
    const semHash = { codigo: def.codigo, valor: v.valor, unidade: def.unidade, coletadoEm: v.coletadoEm, indeterminado: v.indeterminado, escopo, detalhe: v.detalhe };
    return { ...semHash, hash: hashMetrica(semHash) };
  });

  return {
    versaoCatalogo: VERSAO_CATALOGO,
    organizacaoId,
    geradoEm: agora.toISOString(),
    conectores: conectores.map((c) => ({ id: c.id, tipo: c.tipo, nome: c.nome, ultimaColetaEm: c.ultimaColetaEm?.toISOString() ?? null })),
    metricas,
  };
}
