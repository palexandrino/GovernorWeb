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
import type { EventoParaDeteccao } from "@/lib/deteccao/regras";

export interface ResumoPersistencia {
  aplicativos: number;
  credenciais: number;
  dispositivos: number;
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
  /** Recebe os eventos já ligados às contas, para as detecções (M12) rodarem sem ler a timeline. */
  saida?: { eventos?: EventoParaDeteccao[] },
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

  const contasDoConector = await tx.conta.findMany({ where: { conectorId }, select: { id: true, idExterno: true, login: true, removidaEm: true } });
  const idConta = new Map(contasDoConector.map((c) => [c.idExterno, c.id]));
  // Login reaproveitado (conta removida e outra nova com o mesmo UPN): o evento vai para a ativa.
  const idPorLogin = new Map(
    contasDoConector
      .filter((c) => c.login)
      .sort((x, y) => Number(x.removidaEm === null) - Number(y.removidaEm === null))
      .map((c) => [c.login as string, c.id]),
  );
  const idsContasInternos = contasDoConector.map((c) => c.id);

  // ── Grupos e associações (substituídos) ───────────────────────────────────
  for (const g of snapshot.grupos) {
    await tx.grupo.upsert({
      where: { conectorId_idExterno: { conectorId, idExterno: g.idExterno } },
      create: { organizacaoId, conectorId, idExterno: g.idExterno, nome: g.nome, email: g.email, tipo: g.tipo, dados: g.dados ?? {}, coletadoEm: agora },
      update: { nome: g.nome, email: g.email, tipo: g.tipo, dados: g.dados ?? {}, coletadoEm: agora },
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
  // Tipo de atribuição que a coleta não conseguiu ler: as roles desse tipo ficam como estavam. A
  // leitura parcial (ex.: Super Admin pelo isAdmin no Google) só entra para a conta sem nenhuma.
  const naoLidas = snapshot.atribuicoesNaoLidas ?? [];
  await tx.papelAtribuido.deleteMany({ where: { contaId: { in: idsContasInternos }, ...(naoLidas.length ? { atribuicao: { notIn: naoLidas } } : {}) } });
  const mantidas = naoLidas.length
    ? new Set(
        (await tx.papelAtribuido.findMany({ where: { contaId: { in: idsContasInternos }, atribuicao: { in: naoLidas } }, select: { contaId: true, atribuicao: true } })).map(
          (m) => `${m.contaId}|${m.atribuicao}`,
        ),
      )
    : new Set<string>();
  const papeis = snapshot.papeis.flatMap((p) => {
    const contaId = idConta.get(p.contaIdExterno);
    return contaId && !mantidas.has(`${contaId}|${p.atribuicao}`)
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
  if (saida) {
    saida.eventos = snapshot.eventos.map((e, i) => ({
      idExterno: e.idExterno,
      conectorId,
      contaId: eventos.at(i)?.contaId ?? null,
      contaAlvoId: e.alvo ? (idPorLogin.get(e.alvo.toLowerCase()) ?? null) : null,
      ocorridoEm: e.ocorridoEm,
      fonte: e.fonte,
      classeUid: e.classeUid,
      atividade: e.atividade,
      resultado: e.resultado,
      atorLogin: e.atorLogin,
      alvo: e.alvo,
      ip: e.ip,
      pais: e.pais,
      aplicativo: e.aplicativo,
      detalhes: e.detalhes,
    }));
  }

  // ── Aplicativos e credenciais (#18): substituídos; só metadados ────────────
  let aplicativos = 0;
  let credenciais = 0;
  if (snapshot.aplicativos) {
    const idsApps: string[] = [];
    const novasCreds: Prisma.CredencialAplicativoCreateManyInput[] = [];
    for (const a of snapshot.aplicativos) {
      const dadosApp = {
        appId: a.appId,
        nome: a.nome,
        tipo: a.tipo,
        doProprioTenant: a.doProprioTenant,
        habilitado: a.habilitado,
        donos: a.donos,
        criadoNaOrigemEm: a.criadoNaOrigemEm,
        coletadoEm: agora,
      };
      const app = await tx.aplicativo.upsert({
        where: { conectorId_idExterno: { conectorId, idExterno: a.idExterno } },
        create: { organizacaoId, conectorId, idExterno: a.idExterno, ...dadosApp },
        update: dadosApp,
        select: { id: true },
      });
      idsApps.push(app.id);
      for (const c of new Map(a.credenciais.map((c) => [c.idExterno, c])).values()) {
        novasCreds.push({ organizacaoId, aplicativoId: app.id, idExterno: c.idExterno, tipo: c.tipo, nome: c.nome, inicio: c.inicio, fim: c.fim });
      }
    }
    // Credenciais substituídas em lote (sem uma ida ao banco por aplicativo).
    for (const lote of emLotes(idsApps)) await tx.credencialAplicativo.deleteMany({ where: { aplicativoId: { in: lote } } });
    for (const lote of emLotes(novasCreds)) await tx.credencialAplicativo.createMany({ data: lote, skipDuplicates: true });
    credenciais = novasCreds.length;
    // Só remove dos tipos efetivamente lidos (um 403 em service principals não apaga os registrados).
    const tipos = snapshot.tiposAplicativoLidos;
    await tx.aplicativo.deleteMany({
      where: { conectorId, idExterno: { notIn: snapshot.aplicativos.map((a) => a.idExterno) }, ...(tipos ? { tipo: { in: tipos } } : {}) },
    });
    aplicativos = snapshot.aplicativos.length;
  }

  // ── Devices (#19): substituídos, ligados às contas por id ou login ─────────
  let dispositivos = 0;
  if (snapshot.dispositivos) {
    const idsDisp: string[] = [];
    const novosVinculos: Prisma.DispositivoContaCreateManyInput[] = [];
    for (const d of snapshot.dispositivos) {
      const dadosDisp = {
        nome: d.nome,
        sistema: d.sistema,
        versaoSistema: d.versaoSistema,
        origem: d.origem,
        vinculo: d.vinculo,
        conformidade: d.conformidade,
        gerenciado: d.gerenciado,
        criptografado: d.criptografado,
        habilitado: d.habilitado,
        ultimoContatoEm: d.ultimoContatoEm,
        coletadoEm: agora,
      };
      const disp = await tx.dispositivo.upsert({
        where: { conectorId_idExterno: { conectorId, idExterno: d.idExterno } },
        create: { organizacaoId, conectorId, idExterno: d.idExterno, ...dadosDisp },
        update: dadosDisp,
        select: { id: true },
      });
      idsDisp.push(disp.id);
      const contasDoDevice = new Set(d.contas.map((ref) => idConta.get(ref) ?? idPorLogin.get(ref.toLowerCase())).filter((id): id is string => Boolean(id)));
      for (const contaId of contasDoDevice) novosVinculos.push({ organizacaoId, dispositivoId: disp.id, contaId });
    }
    for (const lote of emLotes(idsDisp)) await tx.dispositivoConta.deleteMany({ where: { dispositivoId: { in: lote } } });
    for (const lote of emLotes(novosVinculos)) await tx.dispositivoConta.createMany({ data: lote, skipDuplicates: true });
    const origens = snapshot.origensDispositivoLidas;
    await tx.dispositivo.deleteMany({
      where: { conectorId, idExterno: { notIn: snapshot.dispositivos.map((d) => d.idExterno) }, ...(origens ? { origem: { in: origens } } : {}) },
    });
    dispositivos = snapshot.dispositivos.length;
  }

  // ── Configuração do tenant (M7) ─────────────────────────────────────────────
  // Retrato mais recente por conector. Ausente = não lida nesta coleta: o anterior fica.
  if (snapshot.configuracao) {
    const dados = snapshot.configuracao as unknown as Prisma.InputJsonValue;
    await tx.configuracaoTenant.upsert({
      where: { organizacaoId_conectorId: { organizacaoId, conectorId } },
      create: { organizacaoId, conectorId, fonte: snapshot.configuracao.fonte, dados, coletadaEm: agora },
      update: { fonte: snapshot.configuracao.fonte, dados, coletadaEm: agora },
    });
  }

  return {
    aplicativos,
    credenciais,
    dispositivos,
    contas: snapshot.contas.length,
    contasRemovidas: removidas.count,
    grupos: snapshot.grupos.length,
    associacoes: associacoes.length,
    papeis: papeis.length,
    licencas: licencas.length,
    eventosNovos,
  };
}
