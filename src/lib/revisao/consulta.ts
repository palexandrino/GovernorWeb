/**
 * Consultas da revisão de acesso (web e métricas). Tudo pela RLS da organização do contexto.
 */
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import { lerPapeisFoto, situacaoRevogacao, type ContaAtual, type SituacaoRevogacao } from "./regras";

export async function listarRevisoes(tx: TransacaoOrganizacao, agora = new Date()) {
  const [revisoes, contagens] = await Promise.all([
    tx.revisaoAcesso.findMany({
      orderBy: { criadaEm: "desc" },
      take: 100,
      select: { id: true, nome: true, escopo: true, conectorNome: true, prazoEm: true, estado: true, criadaEm: true, encerradaEm: true, criador: { select: { nome: true } } },
    }),
    tx.revisaoItem.groupBy({ by: ["revisaoId", "decisao"], _count: { _all: true } }),
  ]);
  const porRevisao = new Map<string, Map<string, number>>();
  for (const c of contagens) {
    const m = porRevisao.get(c.revisaoId) ?? new Map<string, number>();
    m.set(c.decisao, c._count._all);
    porRevisao.set(c.revisaoId, m);
  }
  return revisoes.map((r) => {
    const m = porRevisao.get(r.id) ?? new Map<string, number>();
    const total = [...m.values()].reduce((a, b) => a + b, 0);
    return { ...r, prazoVencido: r.estado === "ABERTA" && r.prazoEm < agora, total, pendentes: m.get("PENDENTE") ?? 0, manter: m.get("MANTER") ?? 0, revogar: m.get("REVOGAR") ?? 0, semDecisao: m.get("SEM_DECISAO") ?? 0 };
  });
}

/** Estado atual (coleta mais recente) das contas, para conferir as revogações. */
export async function contasAtuais(tx: TransacaoOrganizacao, ids: string[]): Promise<Map<string, ContaAtual>> {
  const contas = [];
  // Em lotes: muitas revogações não estouram o limite de parâmetros da consulta.
  for (let i = 0; i < ids.length; i += 5000) {
    contas.push(
      ...(await tx.conta.findMany({
        where: { id: { in: ids.slice(i, i + 5000) } },
        select: { id: true, removidaEm: true, habilitada: true, papeis: { where: { privilegiado: true }, select: { papelIdExterno: true, escopo: true, atribuicao: true } } },
      })),
    );
  }
  return new Map(
    contas.map((c) => [c.id, { removida: c.removidaEm !== null, habilitada: c.habilitada, papeis: new Set(c.papeis.map((p) => `${p.papelIdExterno}|${p.escopo}`)) }]),
  );
}

export const FILTROS_ITEM = ["TODOS", "PENDENTE", "MANTER", "REVOGAR", "SEM_DECISAO"] as const;

/** Mesma normalização do banco (revisao_normalizar_email): sem espaços, minúsculas, NFKC. */
const normalizar = (v: string | null | undefined) => {
  const t = v?.trim().normalize("NFKC").toLowerCase();
  return t ? t : null;
};

/**
 * Contas e pessoas do próprio operador, com a mesma regra do trigger do banco (identidade forte,
 * e-mail normalizado, vínculo atual e da foto). Só para a tela esconder os botões: quem barra é o banco.
 */
async function proprioAcesso(tx: TransacaoOrganizacao, operadorId: string, revisaoId: string) {
  const op = await tx.operador.findUnique({ where: { id: operadorId }, select: { email: true, provedor: true, sujeitoExterno: true } });
  if (!op) return { email: null, contas: new Set<string>(), pessoas: new Set<string>() };
  const email = normalizar(op.email);
  const tipo = op.provedor === "ENTRA" ? "MICROSOFT" : op.provedor === "GOOGLE" ? "GOOGLE" : null;
  const candidatas = await tx.conta.findMany({
    where: {
      OR: [
        ...(tipo ? [{ idExterno: op.sujeitoExterno, conector: { tipo } }] : []),
        ...(email ? [{ login: { equals: email, mode: "insensitive" as const } }, { email: { equals: email, mode: "insensitive" as const } }] : []),
      ],
    },
    select: { id: true, pessoaId: true },
    take: 50,
  });
  const contas = new Set(candidatas.map((c) => c.id));
  const daFoto = contas.size ? await tx.revisaoItem.findMany({ where: { revisaoId, contaId: { in: [...contas] } }, select: { pessoaId: true } }) : [];
  const pessoas = new Set([...candidatas, ...daFoto].map((c) => c.pessoaId).filter((p): p is string => p !== null));
  return { email, contas, pessoas };
}

export async function detalheRevisao(tx: TransacaoOrganizacao, id: string, filtro: (typeof FILTROS_ITEM)[number] = "TODOS", operadorId?: string) {
  const revisao = await tx.revisaoAcesso.findUnique({
    where: { id },
    select: {
      id: true, nome: true, escopo: true, conectorNome: true, prazoEm: true, estado: true, criadaEm: true, encerradaEm: true,
      criador: { select: { nome: true } }, encerrador: { select: { nome: true } },
    },
  });
  if (!revisao) return null;
  const [itens, contagens] = await Promise.all([
    tx.revisaoItem.findMany({
      where: { revisaoId: id, ...(filtro === "TODOS" ? {} : { decisao: filtro }) },
      orderBy: [{ conectorNome: "asc" }, { contaLogin: "asc" }],
      take: 2000,
      select: {
        id: true, contaId: true, pessoaId: true, conectorNome: true, contaLogin: true, contaEmail: true, contaNome: true, tipoConta: true, habilitada: true,
        mfaRegistrado: true, ultimoLoginEm: true, papeis: true, papeisTruncados: true, decisao: true, decididaEm: true, justificativa: true, decisor: { select: { nome: true } },
      },
    }),
    tx.revisaoItem.groupBy({ by: ["decisao"], where: { revisaoId: id }, _count: { _all: true } }),
  ]);
  const atuais = await contasAtuais(tx, itens.filter((i) => i.decisao === "REVOGAR").map((i) => i.contaId));
  const proprio = operadorId ? await proprioAcesso(tx, operadorId, id) : { email: null, contas: new Set<string>(), pessoas: new Set<string>() };
  const pessoaAtual = new Map((await tx.conta.findMany({ where: { id: { in: itens.map((i) => i.contaId) } }, select: { id: true, pessoaId: true } })).map((c) => [c.id, c.pessoaId]));
  const porDecisao = new Map(contagens.map((c) => [c.decisao, c._count._all]));
  return {
    revisao,
    porDecisao,
    total: [...porDecisao.values()].reduce((a, b) => a + b, 0),
    itens: itens.map((i) => {
      const papeis = lerPapeisFoto(i.papeis);
      const situacao: SituacaoRevogacao | null = i.decisao === "REVOGAR" ? situacaoRevogacao(revisao.escopo, papeis, atuais.get(i.contaId), i.papeisTruncados) : null;
      const atualPessoa = pessoaAtual.get(i.contaId) ?? null;
      const propria =
        proprio.contas.has(i.contaId) ||
        (i.pessoaId !== null && proprio.pessoas.has(i.pessoaId)) ||
        (atualPessoa !== null && proprio.pessoas.has(atualPessoa)) ||
        (proprio.email !== null && (normalizar(i.contaLogin) === proprio.email || normalizar(i.contaEmail) === proprio.email));
      return { ...i, papeis, situacao, propria };
    }),
  };
}

/** Itens para a exportação (evidência), sem limite de tela. */
export async function itensParaExportar(tx: TransacaoOrganizacao, id: string) {
  return tx.revisaoItem.findMany({
    where: { revisaoId: id },
    orderBy: [{ conectorNome: "asc" }, { contaLogin: "asc" }],
    take: 5000,
    select: {
      conectorNome: true, contaLogin: true, contaNome: true, tipoConta: true, habilitada: true, mfaRegistrado: true, ultimoLoginEm: true,
      papeis: true, decisao: true, decididaEm: true, justificativa: true, decisor: { select: { nome: true, email: true } },
    },
  });
}

/** Escopos que contam como revisão abrangente para a métrica de periodicidade. */
const ESCOPOS_ABRANGENTES = ["PRIVILEGIADAS", "CONECTOR"];
const LIMITE_REVOGACOES = 20_000;

/**
 * Métricas: revogações decididas e ainda não aplicadas e a última revisão concluída. Só contagens e
 * datas.
 *  - Revogação: vale a decisão mais recente de cada conta (uma revogação antiga superada por um
 *    "manter" numa campanha nova não conta). Conta sem coleta (conector removido) deixa a métrica
 *    indeterminada, em vez de contar como aplicada.
 *  - Periodicidade: só conta campanha encerrada de escopo abrangente (privilegiadas ou um conector)
 *    e sem nenhum item "sem decisão": abrir e encerrar uma campanha vazia não zera o relógio.
 */
export async function indicadoresRevisao(tx: TransacaoOrganizacao) {
  const [decididos, encerradas] = await Promise.all([
    tx.revisaoItem.findMany({
      where: { decisao: { in: ["MANTER", "REVOGAR"] } },
      orderBy: { decididaEm: "desc" },
      take: LIMITE_REVOGACOES + 1,
      select: { contaId: true, decisao: true, papeis: true, papeisTruncados: true, revisao: { select: { escopo: true } } },
    }),
    tx.revisaoAcesso.findMany({
      where: { estado: "ENCERRADA", escopo: { in: ESCOPOS_ABRANGENTES }, itens: { none: { decisao: "SEM_DECISAO" } } },
      orderBy: { encerradaEm: "desc" },
      take: 1,
      select: { encerradaEm: true, escopo: true, _count: { select: { itens: true } } },
    }),
  ]);
  const truncado = decididos.length > LIMITE_REVOGACOES;
  const ultimaPorConta = new Map<string, (typeof decididos)[number]>();
  for (const d of decididos.slice(0, LIMITE_REVOGACOES)) if (!ultimaPorConta.has(d.contaId)) ultimaPorConta.set(d.contaId, d);
  const revogar = [...ultimaPorConta.values()].filter((d) => d.decisao === "REVOGAR");
  const atuais = await contasAtuais(tx, revogar.map((r) => r.contaId));
  const situacoes = revogar.map((r) => situacaoRevogacao(r.revisao.escopo, lerPapeisFoto(r.papeis), atuais.get(r.contaId), r.papeisTruncados));
  const ultima = encerradas[0];
  return {
    naoAplicadas: situacoes.filter((s) => s === "PENDENTE").length,
    indeterminadas: situacoes.filter((s) => s === "INDETERMINADA").length,
    revogacoes: revogar.length,
    truncado,
    ultimaConcluidaEm: ultima?.encerradaEm ?? null,
    ultimaConcluidaEscopo: ultima?.escopo ?? null,
    ultimaConcluidaItens: ultima?._count.itens ?? 0,
  };
}
