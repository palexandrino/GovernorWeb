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
 * Garantia: pelo menos uma vez. Se o processo cair entre o POST e a gravação, o alerta sai de novo
 * com o mesmo `x-governorweb-id`, e o receptor descarta a repetição.
 */
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import type { ConfigAlertas } from "./config";
import { montarCorpo, type AlertaParaEnvio } from "./montar";
import type { ResultadoEnvio } from "./webhook";

export const LOTE_ENTREGA = 20;
export const MAX_TENTATIVAS = 5;
/** Reserva de um alerta reivindicado: tempo para enviar e gravar o resultado. */
export const RESERVA_MIN = 10;
/** Orçamento de tempo de uma rodada de entrega. */
export const ORCAMENTO_MS = 30_000;

type NaOrganizacao = <T>(fn: (tx: TransacaoOrganizacao) => Promise<T>) => Promise<T>;
type Enviar = (corpo: string, id: string, agora?: Date) => Promise<ResultadoEnvio>;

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
  config: ConfigAlertas,
  enviar: Enviar,
  agora = () => new Date(),
  orcamentoMs = ORCAMENTO_MS,
): Promise<{ enviados: number; falhas: number; interrompido: boolean }> {
  const inicio = Date.now();
  const momento = agora();
  const reserva = new Date(momento.getTime() + RESERVA_MIN * 60_000);
  // A RLS restringe à organização do contexto; o filtro explícito só deixa a intenção clara.
  const lote = await naOrganizacao(
    (tx) => tx.$queryRaw<Reivindicado[]>`
      WITH escolhidos AS (
        SELECT a.id FROM public.alerta_saida a
         WHERE a.organizacao_id = ${organizacaoId}::uuid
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
  const tratados = new Set<string>();
  for (const p of lote) {
    if (Date.now() - inicio > orcamentoMs) {
      interrompido = true;
      break;
    }
    tratados.add(p.id);
    const alerta: AlertaParaEnvio = { id: p.id, organizacaoId, origem: p.origem as AlertaParaEnvio["origem"], categoria: p.categoria, severidade: p.severidade, criadoEm: p.criado_em };
    const r = await enviar(montarCorpo(alerta, config.urlPublica), p.id, agora());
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
    if (!r.ok && r.erro === "tempo esgotado") {
      interrompido = true;
      break;
    }
  }
  // Devolve à fila, sem esperar a reserva vencer, o que ficou sem envio nesta rodada.
  const devolver = lote.filter((p) => !tratados.has(p.id)).map((p) => p.id);
  if (devolver.length) {
    await naOrganizacao((tx) => tx.alertaSaida.updateMany({ where: { id: { in: devolver }, estado: "PENDENTE" }, data: { proximaTentativaEm: momento } }));
  }
  return { enviados, falhas, interrompido };
}
