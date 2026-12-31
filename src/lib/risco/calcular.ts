/**
 * Junta os fatores do score de risco no banco (web, role da aplicação).
 * As detecções entram só como contagem (função do banco), sem evidência: o score aparece para
 * todo membro, e o detalhe das detecções continua restrito à permissão de timeline.
 */
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import type { Severidade } from "@/lib/postura/regras";
import { calcularRisco, JANELA_DETECCOES_DIAS, type Contagem, type Risco } from "./score";

const SEVERIDADES = new Set<string>(["CRITICA", "ALTA", "MEDIA", "BAIXA"]);

interface Acumulado {
  privilegioAtivo: boolean;
  privilegioElegivel: boolean;
  constatacoes: Map<Severidade, number>;
  deteccoes: Map<Severidade, number>;
}

const somarEm = (m: Map<Severidade, number>, s: Severidade, n: number) => m.set(s, (m.get(s) ?? 0) + n);
const contagem = (m: Map<Severidade, number>): Contagem => Object.fromEntries(m) as Contagem;

/**
 * Risco das pessoas informadas (ou de todas, sem `pessoaIds`). Pessoas sem nenhum fator não
 * aparecem no mapa: use RISCO_ZERO para elas.
 */
export async function calcularRiscos(tx: TransacaoOrganizacao, pessoaIds?: readonly string[], agora = new Date()): Promise<Map<string, Risco>> {
  if (pessoaIds && pessoaIds.length === 0) return new Map();
  const filtroPessoa = pessoaIds ? { in: [...pessoaIds] } : { not: null };
  const desde = new Date(agora.getTime() - JANELA_DETECCOES_DIAS * 86_400_000);

  const [papeis, constatacoes, deteccoes] = await Promise.all([
    tx.papelAtribuido.findMany({
      where: { privilegiado: true, conta: { removidaEm: null, pessoaId: filtroPessoa } },
      select: { atribuicao: true, conta: { select: { pessoaId: true } } },
    }),
    tx.constatacao.groupBy({ by: ["pessoaId", "severidade"], where: { resolvidaEm: null, pessoaId: filtroPessoa }, _count: { _all: true } }),
    tx.$queryRaw<{ pessoa_id: string | null; severidade: string; n: bigint }[]>`SELECT pessoa_id, severidade, n FROM deteccao_contagem_por_pessoa(${desde})`,
  ]);

  const acc = new Map<string, Acumulado>();
  const de = (id: string): Acumulado => {
    let a = acc.get(id);
    if (!a) {
      a = { privilegioAtivo: false, privilegioElegivel: false, constatacoes: new Map(), deteccoes: new Map() };
      acc.set(id, a);
    }
    return a;
  };
  const alvo = pessoaIds ? new Set(pessoaIds) : null;

  for (const p of papeis) {
    if (!p.conta.pessoaId) continue;
    const a = de(p.conta.pessoaId);
    if (p.atribuicao === "ELEGIVEL") a.privilegioElegivel = true;
    else a.privilegioAtivo = true;
  }
  for (const c of constatacoes) {
    if (!c.pessoaId || !SEVERIDADES.has(c.severidade)) continue;
    const a = de(c.pessoaId);
    somarEm(a.constatacoes, c.severidade as Severidade, c._count._all);
  }
  for (const d of deteccoes) {
    if (!d.pessoa_id || !SEVERIDADES.has(d.severidade) || (alvo && !alvo.has(d.pessoa_id))) continue;
    const a = de(d.pessoa_id);
    somarEm(a.deteccoes, d.severidade as Severidade, Number(d.n));
  }

  return new Map([...acc.entries()].map(([id, a]) => [id, calcularRisco({ ...a, constatacoes: contagem(a.constatacoes), deteccoes: contagem(a.deteccoes) })]));
}
