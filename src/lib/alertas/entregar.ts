/**
 * Entrega dos alertas pendentes de uma organização (coletor). Roda depois do commit de cada coleta
 * e, independente de coleta, a cada minuto no laço do coletor: um alerta não depende de a próxima
 * coleta da organização dar certo para sair.
 *
 * 1. Numa transação curta, reivindica um lote (as mais graves primeiro) com FOR UPDATE SKIP LOCKED
 *    e empurra a próxima tentativa para daqui a RESERVA_MIN (reserva). Dois coletores não pegam o
 *    mesmo alerta; se o processo cair no meio, a reserva vence e o alerta volta para a fila.
 * 2. Envia fora da transação (o HTTP não segura o banco), dentro de um orçamento de tempo, e para no
 *    primeiro tempo esgotado: um receptor lento não trava o laço do coletor.
 * 3. Grava o resultado. Falha: nova tentativa com espera crescente (5 min, 10, 20, 40...), até 5.
 *
 * Roda por canal (webhook, e-mail, Sentinel, syslog, Jira, ServiceNow): cada um tem a própria fila,
 * orçamento e tentativas. Numa rodada (criarRodada), o canal que não respondeu a tempo sai para todas
 * as organizações, e a rodada inteira tem orçamento total: um destino fora do ar não segura os outros
 * nem o laço de coleta.
 *
 * Garantia: pelo menos uma vez. Se o processo cair entre o POST e a gravação, o alerta sai de novo
 * com o mesmo id (cabeçalho, campo ou rótulo, conforme o canal), e o receptor descarta a repetição;
 * nos canais de chamado, o próprio GovernorWeb procura o chamado já aberto antes de abrir outro.
 */
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import type { Canal } from "./config";
import type { Enviar } from "./canais";
import type { AlertaParaEnvio } from "./montar";

export const LOTE_ENTREGA = 20;
export const MAX_TENTATIVAS = 5;
/** Reserva de um alerta reivindicado: tempo para enviar e gravar o resultado. */
export const RESERVA_MIN = 10;
/** Orçamento de tempo de uma rodada de entrega (por organização e canal). */
export const ORCAMENTO_MS = 30_000;
/** Orçamento total de uma rodada (todas as organizações e canais): a entrega não segura o laço de coleta. */
export const ORCAMENTO_RODADA_MS = 60_000;
/** Pendência mais velha que isto (canal desligado e religado, coletor parado) é descartada, não enviada. */
export const EXPIRACAO_PENDENTE_H = 24;

/**
 * Uma rodada de entrega: orçamento total e disjuntor por canal, valendo para todas as organizações.
 * Canal que não respondeu a tempo fica de fora até a próxima rodada: um Jira inacessível não custa
 * 30 segundos em cada organização nem segura o e-mail.
 */
export function criarRodada(orcamentoTotalMs = ORCAMENTO_RODADA_MS, relogio = () => Date.now()) {
  const inicio = relogio();
  const suspensos = new Set<Canal>();
  const restante = () => orcamentoTotalMs - (relogio() - inicio);
  return {
    restante,
    pode: (canal: Canal) => !suspensos.has(canal) && restante() > 0,
    registrar: (canal: Canal, r: { tempoEsgotado: boolean }) => {
      if (r.tempoEsgotado) suspensos.add(canal);
    },
    suspensos: () => [...suspensos],
  };
}
export type Rodada = ReturnType<typeof criarRodada>;

type NaOrganizacao = <T>(fn: (tx: TransacaoOrganizacao) => Promise<T>) => Promise<T>;

export function proximaTentativa(tentativas: number, agora: Date): Date {
  const minutos = Math.min(5 * 2 ** Math.max(0, tentativas - 1), 360);
  return new Date(agora.getTime() + minutos * 60_000);
}

interface Reivindicado {
  id: string;
  origem: string;
  categoria: string;
  severidade: string;
  criado_em: Date;
  tentativas: number;
}

export async function entregarAlertas(
  naOrganizacao: NaOrganizacao,
  organizacaoId: string,
  canal: Canal,
  enviar: Enviar,
  agora = () => new Date(),
  orcamentoMs = ORCAMENTO_MS,
): Promise<{ enviados: number; falhas: number; interrompido: boolean; tempoEsgotado: boolean; expirados: number }> {
  const inicio = Date.now();
  const momento = agora();
  const reserva = new Date(momento.getTime() + RESERVA_MIN * 60_000);
  // Pendência velha demais não sai mais (canal religado depois de semanas, coletor parado): vira
  // FALHOU com o motivo, em vez de despejar alertas de dias atrás ou abrir chamados obsoletos.
  const limite = new Date(momento.getTime() - EXPIRACAO_PENDENTE_H * 3_600_000);
  const expirados = await naOrganizacao((tx) =>
    tx.alertaSaida.updateMany({
      where: { organizacaoId, canal, estado: "PENDENTE", criadoEm: { lt: limite } },
      data: { estado: "FALHOU", ultimoErro: `expirado: mais de ${EXPIRACAO_PENDENTE_H} h sem entrega (canal desligado ou coletor parado)` },
    }),
  );
  // A RLS restringe à organização do contexto; o filtro explícito só deixa a intenção clara.
  const lote = await naOrganizacao(
    (tx) => tx.$queryRaw<Reivindicado[]>`
      WITH escolhidos AS (
        SELECT a.id FROM public.alerta_saida a
         WHERE a.organizacao_id = ${organizacaoId}::uuid
           AND a.canal = ${canal}
           AND a.estado = 'PENDENTE' AND a.proxima_tentativa_em <= ${momento}
         ORDER BY array_position(ARRAY['CRITICA','ALTA','MEDIA','BAIXA'], a.severidade), a.criado_em
         LIMIT ${LOTE_ENTREGA}
         FOR UPDATE SKIP LOCKED
      )
      UPDATE public.alerta_saida s SET proxima_tentativa_em = ${reserva}
        FROM escolhidos e WHERE s.id = e.id
      RETURNING s.id, s.origem, s.categoria, s.severidade, s.criado_em, s.tentativas`,
  );
  const ordem = ["CRITICA", "ALTA", "MEDIA", "BAIXA"];
  lote.sort((a, b) => ordem.indexOf(a.severidade) - ordem.indexOf(b.severidade) || a.criado_em.getTime() - b.criado_em.getTime());

  let enviados = 0;
  let falhas = 0;
  let interrompido = false;
  let tempoEsgotado = false;
  const tratados = new Set<string>();
  for (const p of lote) {
    if (Date.now() - inicio > orcamentoMs) {
      interrompido = true;
      break;
    }
    tratados.add(p.id);
    const alerta: AlertaParaEnvio = { id: p.id, organizacaoId, origem: p.origem as AlertaParaEnvio["origem"], categoria: p.categoria, severidade: p.severidade, criadoEm: p.criado_em };
    const r = await enviar(alerta, agora());
    const tentativas = p.tentativas + 1;
    if (r.ok) enviados++;
    else falhas++;
    await naOrganizacao((tx) =>
      tx.alertaSaida.update({
        where: { id: p.id },
        data: r.ok
          ? { estado: "ENVIADO", tentativas, enviadoEm: agora(), ultimoErro: null }
          : { estado: tentativas >= MAX_TENTATIVAS ? "FALHOU" : "PENDENTE", tentativas, proximaTentativaEm: proximaTentativa(tentativas, agora()), ultimoErro: (r.erro ?? "falha").slice(0, 300) },
      }),
    );
    // Receptor que não responde: não insiste no resto do lote nesta rodada.
    if (!r.ok && r.tempoEsgotado) {
      interrompido = true;
      tempoEsgotado = true;
      break;
    }
  }
  // Devolve à fila, sem esperar a reserva vencer, o que ficou sem envio nesta rodada.
  const devolver = lote.filter((p) => !tratados.has(p.id)).map((p) => p.id);
  if (devolver.length) {
    await naOrganizacao((tx) => tx.alertaSaida.updateMany({ where: { id: { in: devolver }, estado: "PENDENTE" }, data: { proximaTentativaEm: momento } }));
  }
  return { enviados, falhas, interrompido, tempoEsgotado, expirados: expirados.count };
}
