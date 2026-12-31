/**
 * Captura o estado do conector antes da coleta e grava as mudanças depois (roda no coletor, dentro
 * da transação da coleta). Ver calcular.ts para as regras de comparação.
 */
import { createHash, randomUUID } from "node:crypto";
import { MARCA_VIA_ENTRA } from "@/lib/identidade/devops-entra";
import type { Prisma } from "@/generated/prisma/client";
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import type { Severidade } from "@/lib/postura/regras";
import type { EstadoAnterior, MudancaCalculada, PapelDerivado, TipoMudanca } from "./calcular";

/** Teto por coleta: uma mudança em massa (ex.: migração de tenant) não vira uma enxurrada. */
export const MAX_MUDANCAS_POR_COLETA = 1000;
const ORDEM: readonly Severidade[] = ["CRITICA", "ALTA", "MEDIA", "BAIXA"];

export async function capturarEstadoAnterior(tx: TransacaoOrganizacao, conectorId: string): Promise<EstadoAnterior> {
  const [contas, papeis, credenciais] = await Promise.all([
    tx.conta.findMany({ where: { conectorId }, select: { idExterno: true, habilitada: true, mfaRegistrado: true, removidaEm: true } }),
    tx.papelAtribuido.findMany({
      // Sem as roles derivadas de grupos do Entra (DevOps): o snapshot não as traz; o drift delas é
      // calculado à parte, antes e depois da derivação (mudancasDerivadas).
      where: { privilegiado: true, conta: { conectorId }, NOT: { papelIdExterno: { contains: MARCA_VIA_ENTRA } } },
      select: { papelIdExterno: true, papelNome: true, escopo: true, atribuicao: true, conta: { select: { idExterno: true } } },
    }),
    tx.aplicativo.findMany({ where: { conectorId }, select: { idExterno: true, tipo: true, credenciais: { select: { idExterno: true } } } }),
  ]);
  return {
    contas: new Map(contas.map((c) => [c.idExterno, { habilitada: c.habilitada, mfaRegistrado: c.mfaRegistrado, removida: c.removidaEm !== null }])),
    papeis: papeis.map((p) => ({ contaIdExterno: p.conta.idExterno, papelIdExterno: p.papelIdExterno, papelNome: p.papelNome, escopo: p.escopo, atribuicao: p.atribuicao })),
    credenciais: new Map(credenciais.map((a) => [a.idExterno, new Set(a.credenciais.map((c) => c.idExterno))])),
    tiposAplicativo: new Set(credenciais.map((a) => a.tipo)),
  };
}

export interface MudancaGravada {
  id: string;
  tipo: TipoMudanca;
  severidade: Severidade;
}

/** Grava as mudanças (as mais graves primeiro, até o teto). Devolve o que gravou, para os alertas. */
export async function registrarMudancas(
  tx: TransacaoOrganizacao,
  dados: { organizacaoId: string; conectorId: string; coletaId: string | null; mudancas: readonly MudancaCalculada[] },
): Promise<{ gravadas: MudancaGravada[]; descartadas: number }> {
  if (dados.mudancas.length === 0) return { gravadas: [], descartadas: 0 };
  const ordenadas = [...dados.mudancas].sort((a, b) => ORDEM.indexOf(a.severidade) - ORDEM.indexOf(b.severidade));
  const escolhidas = ordenadas.slice(0, MAX_MUDANCAS_POR_COLETA);

  const idsContas = [...new Set(escolhidas.map((m) => m.contaIdExterno).filter((x): x is string => !!x))];
  const idsApps = [...new Set(escolhidas.map((m) => m.aplicativoIdExterno).filter((x): x is string => !!x))];
  const [contas, apps] = await Promise.all([
    idsContas.length ? tx.conta.findMany({ where: { conectorId: dados.conectorId, idExterno: { in: idsContas } }, select: { id: true, idExterno: true } }) : [],
    idsApps.length ? tx.aplicativo.findMany({ where: { conectorId: dados.conectorId, idExterno: { in: idsApps } }, select: { id: true, idExterno: true } }) : [],
  ]);
  const conta = new Map(contas.map((c) => [c.idExterno, c.id]));
  const app = new Map(apps.map((a) => [a.idExterno, a.id]));
  // Sem coleta (ex.: carga de demonstração), a chave usa um id próprio para continuar única.
  const lote = dados.coletaId ?? randomUUID();

  const linhas = escolhidas.map((m) => ({
    id: randomUUID(),
    organizacaoId: dados.organizacaoId,
    conectorId: dados.conectorId,
    coletaId: dados.coletaId,
    tipo: m.tipo,
    severidade: m.severidade,
    // Hash da referência: tamanho fixo, sem corte que juntasse duas mudanças na mesma chave.
    chave: `${lote}:${createHash("sha256").update(m.referencia).digest("hex")}`,
    titulo: [...m.titulo].slice(0, 300).join(""),
    contaId: m.contaIdExterno ? (conta.get(m.contaIdExterno) ?? null) : null,
    aplicativoId: m.aplicativoIdExterno ? (app.get(m.aplicativoIdExterno) ?? null) : null,
    detalhes: caberDetalhes(m.detalhes) as Prisma.InputJsonValue,
  }));
  for (let i = 0; i < linhas.length; i += 500) await tx.mudanca.createMany({ data: linhas.slice(i, i + 500) });
  return { gravadas: linhas.map((l) => ({ id: l.id, tipo: l.tipo, severidade: l.severidade })), descartadas: dados.mudancas.length - escolhidas.length };
}

/**
 * O banco limita os detalhes a 2048 bytes (jsonb). O corte de cada campo é em caracteres, e texto
 * com caracteres de vários bytes passaria do limite e derrubaria a coleta inteira, para sempre (a
 * mesma mudança seria recalculada a cada coleta). Encolhe com folga; no limite, fica sem detalhes.
 */
export const MAX_BYTES_DETALHES = 1500;
export function caberDetalhes(d: Record<string, string | boolean | null>): Record<string, string | boolean | null> {
  const bytes = (x: object) => Buffer.byteLength(JSON.stringify(x), "utf8");
  if (bytes(d) <= MAX_BYTES_DETALHES) return d;
  for (const n of [80, 40, 16]) {
    const curto = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === "string" ? [...v].slice(0, n).join("") : v]));
    if (bytes(curto) <= MAX_BYTES_DETALHES) return curto;
  }
  return { detalhesOmitidos: true };
}

/**
 * Roles privilegiadas do DevOps derivadas de grupos do Entra, em toda a organização. Capturadas
 * antes da coleta (a gravação do snapshot do DevOps apaga e a derivação recria) e depois da
 * derivação, para o drift delas (calcularMudancasDerivadas).
 */
export async function capturarPapeisDerivados(tx: TransacaoOrganizacao): Promise<PapelDerivado[]> {
  const linhas = await tx.papelAtribuido.findMany({
    where: { privilegiado: true, papelIdExterno: { contains: MARCA_VIA_ENTRA } },
    select: { papelIdExterno: true, papelNome: true, escopo: true, conta: { select: { conectorId: true, idExterno: true, login: true, nomeExibicao: true } } },
  });
  return linhas.map((l) => ({
    conectorId: l.conta.conectorId,
    contaIdExterno: l.conta.idExterno,
    nomeConta: l.conta.login ?? l.conta.nomeExibicao ?? l.conta.idExterno,
    papelBase: l.papelIdExterno.split(MARCA_VIA_ENTRA)[0] ?? l.papelIdExterno,
    papelNome: l.papelNome,
    escopo: l.escopo,
  }));
}
