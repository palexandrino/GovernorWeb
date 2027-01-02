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

/** Estado da fila de alertas nos últimos 30 dias, por canal (Configurações). */
export async function resumoAlertas(tx: TransacaoOrganizacao, agora = new Date()) {
  const desde = new Date(agora.getTime() - 30 * 86_400_000);
  const parado = new Date(agora.getTime() - 24 * 3_600_000);
  const [porEstado, ultimos, falhas, parados] = await Promise.all([
    tx.alertaSaida.groupBy({ by: ["canal", "estado"], where: { criadoEm: { gte: desde } }, _count: { _all: true } }),
    tx.alertaSaida.groupBy({ by: ["canal"], where: { estado: "ENVIADO" }, _max: { enviadoEm: true } }),
    // Último erro de cada canal (um por canal).
    tx.alertaSaida.findMany({ where: { ultimoErro: { not: null } }, orderBy: { criadoEm: "desc" }, distinct: ["canal"], select: { canal: true, ultimoErro: true, tentativas: true } }),
    // Pendentes há mais de 24 h: o coletor não entrega mais esse canal (desligado na configuração).
    tx.alertaSaida.groupBy({ by: ["canal"], where: { estado: "PENDENTE", criadoEm: { lt: parado } }, _count: { _all: true } }),
  ]);
  const canais = [...new Set([...porEstado.map((p) => p.canal), ...falhas.map((f) => f.canal), ...parados.map((p) => p.canal)])].sort();
  const contar = (canal: string, estado: string) => porEstado.find((p) => p.canal === canal && p.estado === estado)?._count._all ?? 0;
  return canais.map((canal) => ({
    canal,
    enviados: contar(canal, "ENVIADO"),
    pendentes: contar(canal, "PENDENTE"),
    desistidos: contar(canal, "FALHOU"),
    ultimoEnvio: ultimos.find((u) => u.canal === canal)?._max.enviadoEm ?? null,
    ultimaFalha: falhas.find((f) => f.canal === canal) ?? null,
    parados: parados.find((p) => p.canal === canal)?._count._all ?? 0,
  }));
}
