/**
 * Consultas da web às mudanças (drift). Qualquer membro da organização lê (postura de identidade).
 */
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import type { TipoMudanca } from "./calcular";

export const PERIODOS_DIAS = [7, 30, 90] as const;

export function listarMudancas(tx: TransacaoOrganizacao, filtro: { dias: number; tipo?: TipoMudanca; severidade?: string }, limite: number, agora = new Date()) {
  return tx.mudanca.findMany({
    where: {
      detectadaEm: { gte: new Date(agora.getTime() - filtro.dias * 86_400_000) },
      ...(filtro.tipo ? { tipo: filtro.tipo } : {}),
      ...(filtro.severidade ? { severidade: filtro.severidade } : {}),
    },
    orderBy: { detectadaEm: "desc" },
    take: limite,
    include: {
      conector: { select: { nome: true } },
      conta: { select: { login: true, pessoaId: true, pessoa: { select: { nomeExibicao: true } } } },
      aplicativo: { select: { id: true, nome: true } },
    },
  });
}

export function contarMudancasPorTipo(tx: TransacaoOrganizacao, dias: number, agora = new Date()) {
  return tx.mudanca.groupBy({ by: ["tipo"], where: { detectadaEm: { gte: new Date(agora.getTime() - dias * 86_400_000) } }, _count: { _all: true } });
}

/** Mudanças recentes das contas de uma pessoa (Pessoa 360). */
export function mudancasDaPessoa(tx: TransacaoOrganizacao, contaIds: readonly string[], agora = new Date()) {
  return tx.mudanca.findMany({
    where: { contaId: { in: [...contaIds] }, detectadaEm: { gte: new Date(agora.getTime() - 90 * 86_400_000) } },
    orderBy: { detectadaEm: "desc" },
    take: 20,
    include: { conector: { select: { nome: true } } },
  });
}

/** Estado da fila de alertas nos últimos 30 dias (Configurações). */
export async function resumoAlertas(tx: TransacaoOrganizacao, agora = new Date()) {
  const desde = new Date(agora.getTime() - 30 * 86_400_000);
  const [porEstado, ultimoEnviado, ultimaFalha] = await Promise.all([
    tx.alertaSaida.groupBy({ by: ["estado"], where: { criadoEm: { gte: desde } }, _count: { _all: true } }),
    tx.alertaSaida.findFirst({ where: { estado: "ENVIADO" }, orderBy: { enviadoEm: "desc" }, select: { enviadoEm: true } }),
    tx.alertaSaida.findFirst({ where: { ultimoErro: { not: null } }, orderBy: { criadoEm: "desc" }, select: { ultimoErro: true, estado: true, tentativas: true } }),
  ]);
  return { porEstado: new Map(porEstado.map((p) => [p.estado, p._count._all])), ultimoEnviado: ultimoEnviado?.enviadoEm ?? null, ultimaFalha };
}
