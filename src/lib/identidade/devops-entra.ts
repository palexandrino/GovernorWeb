/**
 * Ligação entre o Azure DevOps e o Entra ID da mesma organização (#43).
 *
 * O conector do DevOps e o conector Microsoft são coletados separadamente. Duas coisas dependem
 * dos dois ao mesmo tempo e por isso rodam depois de cada coleta (de qualquer um deles):
 *
 *  - quem é admin do DevOps por um grupo do Entra aninhado no grupo de administração recebe o
 *    papel privilegiado na conta do DevOps (um nível, com os membros que o conector Microsoft
 *    já coletou). Sem isso, a conta órfã de um admin por grupo sairia ALTA em vez de CRÍTICA;
 *  - o mapa objectId → conta do Entra, usado na unificação de pessoas.
 *
 * Só vale entre um conector DevOps e o conector Microsoft do MESMO tenant (configuracao.tenantId).
 */
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import type { ConstatacaoCalculada } from "@/lib/postura/regras";
import { REGRAS } from "@/lib/postura/regras";

/** Marca do papel derivado: a persistência do DevOps substitui todos e a derivação recria. */
export const MARCA_VIA_ENTRA = ":via-entra:";

type DadosGrupoAdmin = { papelAdmin?: { papelIdExterno?: unknown; papelNome?: unknown; escopo?: unknown }; gruposEntra?: unknown };
type DadosContaDevOps = { origem?: unknown; idNaOrigem?: unknown };

const minusculo = (v: unknown) => (typeof v === "string" && v ? v.toLowerCase() : null);

export interface ParEntra {
  msId: string;
  /** O conector Microsoft já concluiu ao menos uma coleta: dá para afirmar que um objectId não existe. */
  coletado: boolean;
}

/** Conector Microsoft de cada conector DevOps (pelo tenant), na organização da transação. */
export async function pareamentoDevOpsEntra(tx: TransacaoOrganizacao): Promise<Map<string, ParEntra | null>> {
  const conectores = await tx.conector.findMany({
    where: { tipo: { in: ["AZURE_DEVOPS", "MICROSOFT"] } },
    select: { id: true, tipo: true, identificadorExterno: true, configuracao: true, ultimaColetaEm: true },
  });
  const msPorTenant = new Map(conectores.filter((c) => c.tipo === "MICROSOFT").map((c) => [c.identificadorExterno.toLowerCase(), { msId: c.id, coletado: c.ultimaColetaEm !== null }]));
  const pares = new Map<string, ParEntra | null>();
  for (const c of conectores.filter((x) => x.tipo === "AZURE_DEVOPS")) {
    const tenant = minusculo((c.configuracao as { tenantId?: unknown } | null)?.tenantId);
    pares.set(c.id, tenant ? (msPorTenant.get(tenant) ?? null) : null);
  }
  return pares;
}

const LOTE = 1000;

/** objectId e origem de uma conta do DevOps, como o coletor gravou em `dados`. */
export function origemDevOps(dados: unknown): { origem: string | null; objectId: string | null } {
  const d = (dados ?? {}) as DadosContaDevOps;
  return { origem: minusculo(d.origem), objectId: minusculo(d.idNaOrigem) };
}

export async function derivarPapeisViaGruposEntra(tx: TransacaoOrganizacao, organizacaoId: string, agora = new Date()): Promise<{ atribuidos: number }> {
  const pares = await pareamentoDevOpsEntra(tx);
  let atribuidos = 0;

  for (const [devopsId, par] of pares) {
    const msId = par?.msId ?? null;
    // Recomeça do zero a cada rodada: membro que saiu do grupo do Entra perde o papel derivado.
    await tx.papelAtribuido.deleteMany({ where: { conta: { conectorId: devopsId }, papelIdExterno: { contains: MARCA_VIA_ENTRA } } });
    if (!msId) continue;

    const pedidos = await pedidosDeAdmin(tx, devopsId);
    if (pedidos.length === 0) continue;

    // Membros (contas do Entra) de cada grupo do Entra citado, como o conector Microsoft coletou.
    const gruposMs = await tx.grupo.findMany({
      where: { conectorId: msId, idExterno: { in: [...new Set(pedidos.map((p) => p.objectId))] } },
      select: { idExterno: true, membros: { select: { conta: { select: { idExterno: true } } } } },
    });
    const membrosPorGrupo = new Map(gruposMs.map((g) => [g.idExterno.toLowerCase(), g.membros.map((m) => m.conta.idExterno.toLowerCase())]));

    // Conta do DevOps de cada objectId (só origem "aad"; "msa" não é a mesma identidade).
    const contasDevOps = await tx.conta.findMany({ where: { conectorId: devopsId, removidaEm: null }, select: { id: true, dados: true } });
    const devopsPorObjectId = new Map<string, string>();
    for (const c of contasDevOps) {
      const { origem, objectId } = origemDevOps(c.dados);
      if (origem === "aad" && objectId) devopsPorObjectId.set(objectId, c.id);
    }

    const novos = pedidos.flatMap((p) =>
      (membrosPorGrupo.get(p.objectId) ?? []).flatMap((membro) => {
        const contaId = devopsPorObjectId.get(membro);
        if (!contaId) return [];
        return [{
          organizacaoId,
          contaId,
          papelIdExterno: `${p.papelIdExterno}${MARCA_VIA_ENTRA}${p.objectId}`.slice(0, 255),
          papelNome: `${p.papelNome} (pelo grupo do Entra ${p.nomeGrupo})`.slice(0, 300),
          escopo: p.escopo,
          atribuicao: "ATIVA",
          privilegiado: true,
          terminaEm: null,
          coletadoEm: agora,
        }];
      }),
    );
    for (let i = 0; i < novos.length; i += LOTE) atribuidos += (await tx.papelAtribuido.createMany({ data: novos.slice(i, i + LOTE), skipDuplicates: true })).count;
  }
  return { atribuidos };
}

type Pedido = { grupoId: string; objectId: string; nomeGrupo: string; papelIdExterno: string; papelNome: string; escopo: string };

/** Grupos do Entra citados nos grupos de administração de um conector DevOps. */
async function pedidosDeAdmin(tx: TransacaoOrganizacao, devopsId: string): Promise<Pedido[]> {
  const admins = await tx.grupo.findMany({ where: { conectorId: devopsId }, select: { id: true, dados: true } });
  const pedidos: Pedido[] = [];
  for (const g of admins) {
    const d = (g.dados ?? {}) as DadosGrupoAdmin;
    const p = d.papelAdmin;
    if (!p || typeof p.papelIdExterno !== "string" || typeof p.papelNome !== "string" || typeof p.escopo !== "string" || !Array.isArray(d.gruposEntra)) continue;
    for (const ge of d.gruposEntra as { objectId?: unknown; nome?: unknown }[]) {
      const objectId = minusculo(ge.objectId);
      if (objectId) pedidos.push({ grupoId: g.id, objectId, nomeGrupo: typeof ge.nome === "string" ? ge.nome : objectId, papelIdExterno: p.papelIdExterno, papelNome: p.papelNome, escopo: p.escopo });
    }
  }
  return pedidos;
}

const titulo = (regra: string, sufixo: string) => `${new Map(Object.entries(REGRAS)).get(regra)?.titulo ?? regra}: ${sufixo}`.slice(0, 300);

/**
 * Constatações que dependem do DevOps e do Entra juntos. Só quando o conector Microsoft do tenant
 * já coletou: antes disso, "não encontrado" não quer dizer nada.
 *
 *  - CONTA_SEM_IDENTIDADE_ENTRA: conta ativa do DevOps (origem aad) cujo objectId não existe mais no
 *    Entra. Típico de quem foi apagado no Entra e segue no DevOps; como não há âncora, a conta fica
 *    sem pessoa, e é esta constatação que aponta o caso (crítica se for admin).
 *  - GRUPO_ADMIN_NAO_EXPANDIDO: grupo do Entra dentro de um grupo de admin do DevOps que não foi
 *    encontrado ou veio sem membros (ex.: fora do limite de grupos lidos). Quem é admin por ele
 *    pode estar invisível.
 */
export async function constatacoesDevOps(tx: TransacaoOrganizacao): Promise<ConstatacaoCalculada[]> {
  const pares = await pareamentoDevOpsEntra(tx);
  const saida: ConstatacaoCalculada[] = [];
  for (const [devopsId, par] of pares) {
    if (!par?.coletado) continue;

    const contas = await tx.conta.findMany({
      where: { conectorId: devopsId, removidaEm: null, habilitada: { not: false } },
      select: { id: true, pessoaId: true, login: true, nomeExibicao: true, dados: true, papeis: { select: { privilegiado: true, atribuicao: true } } },
    });
    const comObjectId = contas.flatMap((c) => {
      const { origem, objectId } = origemDevOps(c.dados);
      return origem === "aad" && objectId ? [{ ...c, objectId }] : [];
    });
    const existentes = new Set(
      (await tx.conta.findMany({ where: { conectorId: par.msId, idExterno: { in: comObjectId.map((c) => c.objectId) } }, select: { idExterno: true } })).map((c) => c.idExterno.toLowerCase()),
    );
    for (const c of comObjectId) {
      if (existentes.has(c.objectId)) continue;
      const admin = c.papeis.some((p) => p.privilegiado && p.atribuicao === "ATIVA");
      saida.push({
        regra: "CONTA_SEM_IDENTIDADE_ENTRA",
        chave: c.id,
        severidade: admin ? "CRITICA" : "ALTA",
        titulo: titulo("CONTA_SEM_IDENTIDADE_ENTRA", c.login ?? c.nomeExibicao ?? c.objectId),
        pessoaId: c.pessoaId,
        contaId: c.id,
        conectorId: devopsId,
        detalhes: { objectId: c.objectId, privilegiada: admin },
      });
    }

    const pedidos = await pedidosDeAdmin(tx, devopsId);
    if (pedidos.length === 0) continue;
    const lidos = await tx.grupo.findMany({
      where: { conectorId: par.msId, idExterno: { in: [...new Set(pedidos.map((p) => p.objectId))] } },
      select: { idExterno: true, _count: { select: { membros: true } } },
    });
    const membros = new Map(lidos.map((g) => [g.idExterno.toLowerCase(), g._count.membros]));
    for (const p of pedidos) {
      const n = membros.get(p.objectId);
      if (n !== undefined && n > 0) continue;
      saida.push({
        regra: "GRUPO_ADMIN_NAO_EXPANDIDO",
        chave: `${p.grupoId}:${p.objectId}`,
        severidade: "MEDIA",
        titulo: titulo("GRUPO_ADMIN_NAO_EXPANDIDO", `${p.nomeGrupo} em ${p.papelNome}`),
        pessoaId: null,
        contaId: null,
        conectorId: devopsId,
        detalhes: { objectId: p.objectId, papel: p.papelNome, escopo: p.escopo, motivo: n === undefined ? "grupo não encontrado no Entra coletado" : "grupo sem membros lidos" },
      });
    }
  }
  return saida;
}
