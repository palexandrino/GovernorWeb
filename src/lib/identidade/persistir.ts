/**
 * Grava o snapshot de um conector na base da organização.
 *
 * Roda dentro de `comOrganizacao` (RLS ativa). O snapshot é tratado como a verdade
 * da fonte naquele momento:
 *  - contas são criadas ou atualizadas; as que sumiram ficam marcadas como removidas
 *    (o histórico e o vínculo com a pessoa não se perdem);
 *  - grupos, associações, roles e licenças do conector são substituídos;
 *  - eventos entram sem duplicar (chave conector + id externo + data).
 */
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import type { Prisma } from "@/generated/prisma/client";
import type { Snapshot } from "@/lib/coleta/tipos";

export interface ResumoPersistencia {
  contas: number;
  contasRemovidas: number;
  grupos: number;
  associacoes: number;
  papeis: number;
  licencas: number;
  eventosNovos: number;
}

const LOTE = 1000;

function emLotes<T>(itens: T[], tamanho = LOTE): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) lotes.push(itens.slice(i, i + tamanho));
  return lotes;
}

export async function persistirSnapshot(
  tx: TransacaoOrganizacao,
  organizacaoId: string,
  conectorId: string,
  snapshot: Snapshot,
  agora = new Date(),
): Promise<ResumoPersistencia> {
  // ── Contas ────────────────────────────────────────────────────────────────
  for (const c of snapshot.contas) {
    const dados = {
      login: c.login,
      nomeExibicao: c.nomeExibicao,
      tipo: c.tipo,
      habilitada: c.habilitada,
      ultimoLoginEm: c.ultimoLoginEm,
      email: c.email,
      matricula: c.matricula,
      departamento: c.departamento,
      cargo: c.cargo,
      criadaNaOrigemEm: c.criadaNaOrigemEm,
      mfaRegistrado: c.mfaRegistrado,
      mfaResistentePhishing: c.mfaResistentePhishing,
      mfaMetodos: c.mfaMetodos,
      dados: c.dados as Prisma.InputJsonValue,
      coletadaEm: agora,
      removidaEm: null,
    };
    await tx.conta.upsert({
      where: { conectorId_idExterno: { conectorId, idExterno: c.idExterno } },
      create: { organizacaoId, conectorId, idExterno: c.idExterno, ...dados },
      update: dados,
    });
  }

  const idsNoSnapshot = snapshot.contas.map((c) => c.idExterno);
  const removidas = await tx.conta.updateMany({
    where: { conectorId, removidaEm: null, idExterno: { notIn: idsNoSnapshot } },
    data: { removidaEm: agora },
  });

  const contasDoConector = await tx.conta.findMany({ where: { conectorId }, select: { id: true, idExterno: true, login: true } });
  const idConta = new Map(contasDoConector.map((c) => [c.idExterno, c.id]));
  const idPorLogin = new Map(contasDoConector.filter((c) => c.login).map((c) => [c.login as string, c.id]));
  const idsContasInternos = contasDoConector.map((c) => c.id);

  // ── Grupos e associações (substituídos) ───────────────────────────────────
  for (const g of snapshot.grupos) {
    await tx.grupo.upsert({
      where: { conectorId_idExterno: { conectorId, idExterno: g.idExterno } },
      create: { organizacaoId, conectorId, idExterno: g.idExterno, nome: g.nome, email: g.email, tipo: g.tipo, coletadoEm: agora },
      update: { nome: g.nome, email: g.email, tipo: g.tipo, coletadoEm: agora },
    });
  }
  await tx.grupo.deleteMany({ where: { conectorId, idExterno: { notIn: snapshot.grupos.map((g) => g.idExterno) } } });
  const gruposDoConector = await tx.grupo.findMany({ where: { conectorId }, select: { id: true, idExterno: true } });
  const idGrupo = new Map(gruposDoConector.map((g) => [g.idExterno, g.id]));

  await tx.contaGrupo.deleteMany({ where: { grupoId: { in: gruposDoConector.map((g) => g.id) } } });
  const associacoes = snapshot.grupos.flatMap((g) => {
    const grupoId = idGrupo.get(g.idExterno);
    if (!grupoId) return [];
    return [...new Set(g.membros)]
      .map((m) => idConta.get(m))
      .filter((contaId): contaId is string => contaId !== undefined)
      .map((contaId) => ({ organizacaoId, contaId, grupoId }));
  });
  for (const lote of emLotes(associacoes)) await tx.contaGrupo.createMany({ data: lote, skipDuplicates: true });

  // ── Roles e licenças (substituídas) ───────────────────────────────────────
  await tx.papelAtribuido.deleteMany({ where: { contaId: { in: idsContasInternos } } });
  const papeis = snapshot.papeis.flatMap((p) => {
    const contaId = idConta.get(p.contaIdExterno);
    return contaId
      ? [{ organizacaoId, contaId, papelIdExterno: p.papelIdExterno, papelNome: p.papelNome, escopo: p.escopo, atribuicao: p.atribuicao, privilegiado: p.privilegiado, terminaEm: p.terminaEm, coletadoEm: agora }]
      : [];
  });
  for (const lote of emLotes(papeis)) await tx.papelAtribuido.createMany({ data: lote, skipDuplicates: true });

  await tx.licenca.deleteMany({ where: { contaId: { in: idsContasInternos } } });
  const licencas = snapshot.licencas.flatMap((l) => {
    const contaId = idConta.get(l.contaIdExterno);
    return contaId ? [{ organizacaoId, contaId, skuId: l.skuId, skuNome: l.skuNome }] : [];
  });
  for (const lote of emLotes(licencas)) await tx.licenca.createMany({ data: lote, skipDuplicates: true });

  // ── Eventos ───────────────────────────────────────────────────────────────
  const meses = new Set(snapshot.eventos.map((e) => `${e.ocorridoEm.getUTCFullYear()}-${e.ocorridoEm.getUTCMonth()}`));
  for (const mes of meses) {
    const [ano, m] = mes.split("-").map(Number);
    await tx.$executeRaw`SELECT evento_garantir_particao(${new Date(Date.UTC(ano ?? 1970, m ?? 0, 15))}::timestamptz)`;
  }
  const eventos = snapshot.eventos.map((e) => ({
    organizacaoId,
    conectorId,
    contaId: (e.atorIdExterno ? idConta.get(e.atorIdExterno) : undefined) ?? (e.atorLogin ? idPorLogin.get(e.atorLogin) : undefined) ?? null,
    idExterno: e.idExterno,
    ocorridoEm: e.ocorridoEm,
    classeUid: e.classeUid,
    atividade: e.atividade,
    resultado: e.resultado,
    atorLogin: e.atorLogin,
    alvo: e.alvo,
    ip: e.ip,
    pais: e.pais,
    cidade: e.cidade,
    aplicativo: e.aplicativo,
    fonte: e.fonte,
    detalhes: e.detalhes as Prisma.InputJsonValue,
    coletadoEm: agora,
  }));
  let eventosNovos = 0;
  for (const lote of emLotes(eventos)) eventosNovos += (await tx.evento.createMany({ data: lote, skipDuplicates: true })).count;

  return {
    contas: snapshot.contas.length,
    contasRemovidas: removidas.count,
    grupos: snapshot.grupos.length,
    associacoes: associacoes.length,
    papeis: papeis.length,
    licencas: licencas.length,
    eventosNovos,
  };
}
