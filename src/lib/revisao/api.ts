/**
 * Resumo das revisões de acesso encerradas para a ponte com o GRCWeb (GET /api/v1/revisoes).
 *
 * Só agregados: escopo, datas, contagens de decisão e a situação das revogações. Nenhum login,
 * nome de pessoa ou motivo sai daqui. Cada revisão leva um hash SHA-256 do próprio conteúdo (mesmo
 * JSON canônico das métricas), que o GRCWeb recalcula e guarda com a evidência.
 */
import { createHash } from "node:crypto";
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import { jsonCanonico } from "@/lib/metricas/calcular";
import { contasAtuais } from "./consulta";
import { lerPapeisFoto, situacaoRevogacao } from "./regras";

export const VERSAO_API_REVISOES = "1";
/** Janela e limite: o suficiente para o ciclo semestral do PCI DSS 7.2.4 e o anual da ISO. */
const JANELA_DIAS = 730;
const LIMITE = 100;

export interface ResumoRevisao {
  id: string;
  nome: string;
  escopo: string;
  conector: string | null;
  abertaEm: string;
  prazoEm: string;
  encerradaEm: string;
  itens: number;
  manter: number;
  revogar: number;
  semDecisao: number;
  revogacoes: { aplicadas: number; pendentes: number; indeterminadas: number };
  hash: string;
}

export function hashRevisao(r: Omit<ResumoRevisao, "hash">): string {
  return createHash("sha256").update(jsonCanonico({ versao: VERSAO_API_REVISOES, ...r }), "utf8").digest("hex");
}

export async function resumoRevisoesEncerradas(tx: TransacaoOrganizacao, agora: Date = new Date()) {
  const revisoes = await tx.revisaoAcesso.findMany({
    where: { estado: "ENCERRADA", encerradaEm: { gte: new Date(agora.getTime() - JANELA_DIAS * 86_400_000) } },
    orderBy: { encerradaEm: "desc" },
    take: LIMITE,
    select: { id: true, nome: true, escopo: true, conectorNome: true, criadaEm: true, prazoEm: true, encerradaEm: true },
  });
  const ids = revisoes.map((r) => r.id);
  const [contagens, revogados] = await Promise.all([
    tx.revisaoItem.groupBy({ by: ["revisaoId", "decisao"], where: { revisaoId: { in: ids } }, _count: { _all: true } }),
    tx.revisaoItem.findMany({ where: { revisaoId: { in: ids }, decisao: "REVOGAR" }, select: { revisaoId: true, contaId: true, papeis: true, papeisTruncados: true } }),
  ]);
  const atuais = await contasAtuais(tx, [...new Set(revogados.map((r) => r.contaId))]);
  const escopoDe = new Map(revisoes.map((r) => [r.id, r.escopo]));
  const porRevisao = new Map<string, Map<string, number>>();
  for (const c of contagens) {
    const m = porRevisao.get(c.revisaoId) ?? new Map<string, number>();
    m.set(c.decisao, c._count._all);
    porRevisao.set(c.revisaoId, m);
  }
  const situacoes = new Map<string, { aplicadas: number; pendentes: number; indeterminadas: number }>();
  for (const r of revogados) {
    const s = situacoes.get(r.revisaoId) ?? { aplicadas: 0, pendentes: 0, indeterminadas: 0 };
    const situacao = situacaoRevogacao(escopoDe.get(r.revisaoId) ?? "", lerPapeisFoto(r.papeis), atuais.get(r.contaId), r.papeisTruncados);
    if (situacao === "APLICADA") s.aplicadas++;
    else if (situacao === "PENDENTE") s.pendentes++;
    else s.indeterminadas++;
    situacoes.set(r.revisaoId, s);
  }
  return {
    versao: VERSAO_API_REVISOES,
    geradoEm: agora.toISOString(),
    revisoes: revisoes.map((r): ResumoRevisao => {
      const m = porRevisao.get(r.id) ?? new Map<string, number>();
      const semHash: Omit<ResumoRevisao, "hash"> = {
        id: r.id,
        nome: r.nome,
        escopo: r.escopo,
        conector: r.conectorNome,
        abertaEm: r.criadaEm.toISOString(),
        prazoEm: r.prazoEm.toISOString(),
        encerradaEm: (r.encerradaEm ?? r.criadaEm).toISOString(),
        itens: [...m.values()].reduce((a, b) => a + b, 0),
        manter: m.get("MANTER") ?? 0,
        revogar: m.get("REVOGAR") ?? 0,
        semDecisao: m.get("SEM_DECISAO") ?? 0,
        revogacoes: situacoes.get(r.id) ?? { aplicadas: 0, pendentes: 0, indeterminadas: 0 },
      };
      return { ...semHash, hash: hashRevisao(semHash) };
    }),
  };
}
