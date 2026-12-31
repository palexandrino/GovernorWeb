/**
 * Grava as detecções de uma coleta (roda no coletor, dentro da transação da coleta).
 *
 * - Os eventos vêm da própria coleta, em memória: o coletor não lê a timeline do banco.
 * - A chave de cada detecção é estável (conector + id do evento que disparou), então coletas que se
 *   sobrepõem não duplicam; `skipDuplicates` faz a inserção idempotente.
 * - Regras de contagem e sequência também são suprimidas quando já existe detecção da mesma regra
 *   para a mesma conta dentro da janela (a rajada pode ter sido vista com outro evento de gatilho).
 */
import type { Prisma } from "@/generated/prisma/client";
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import type { ValorSimples } from "@/lib/coleta/tipos";
import type { Severidade } from "@/lib/postura/regras";
import { avaliarDeteccoes, REGRAS_DETECCAO, type DeteccaoCalculada, type EventoParaDeteccao, type RegraDeteccao, type UltimoLogin } from "./regras";

const MINUTO = 60_000;

/**
 * Teto da evidência em bytes. A coluna aceita até 4096 (CHECK no banco) e o texto vem de fontes
 * externas (nome de aplicativo, alvo, atividade), às vezes com caracteres de vários bytes: uma
 * detecção grande demais derrubaria a transação da coleta inteira. Sobra folga para o jsonb.
 */
export const MAX_BYTES_EVIDENCIA = 3000;

/** Encurta os textos mais longos (pela metade, repetidamente) até a evidência caber no teto. */
export function limitarEvidencia(detalhes: Readonly<Record<string, ValorSimples>>, maxBytes = MAX_BYTES_EVIDENCIA): Record<string, ValorSimples> {
  const saida = new Map(Object.entries(detalhes));
  const tamanho = () => Buffer.byteLength(JSON.stringify(Object.fromEntries(saida)), "utf8");
  for (let i = 0; i < 64 && tamanho() > maxBytes; i++) {
    let maior: [string, string] | null = null;
    for (const [k, v] of saida) if (typeof v === "string" && (!maior || v.length > maior[1].length)) maior = [k, v];
    if (!maior || maior[1].length <= 1) break;
    saida.set(maior[0], `${[...maior[1]].slice(0, Math.floor([...maior[1]].length / 2)).join("")}…`);
  }
  // Último recurso (muitos campos não textuais): fica só o marcador de evidência cortada.
  return tamanho() > maxBytes ? { evidenciaCortada: true } : Object.fromEntries(saida);
}

function janelaDeSupressao(r: RegraDeteccao | undefined): number {
  return r && (r.tipo === "CONTAGEM" || r.tipo === "SEQUENCIA") ? r.janelaMin * MINUTO : 0;
}

/** Remove as detecções que repetem uma já gravada (mesma regra e conta, dentro da janela). */
export function suprimirRepetidas(
  novas: readonly DeteccaoCalculada[],
  existentes: readonly { regra: string; chave: string; contaId: string | null; ocorridaEm: Date }[],
  regras: readonly RegraDeteccao[] = REGRAS_DETECCAO,
): DeteccaoCalculada[] {
  const porId = new Map(regras.map((r) => [r.id, r]));
  return novas.filter((d) => {
    const janela = janelaDeSupressao(porId.get(d.regra));
    if (!janela || !d.contaId) return true;
    return !existentes.some(
      (x) => x.regra === d.regra && x.contaId === d.contaId && x.chave !== d.chave && Math.abs(x.ocorridaEm.getTime() - d.ocorridaEm.getTime()) < janela,
    );
  });
}

export async function registrarDeteccoes(
  tx: TransacaoOrganizacao,
  organizacaoId: string,
  eventos: readonly EventoParaDeteccao[],
): Promise<{ novas: number; gravadas: { id: string; regra: string; severidade: Severidade }[] }> {
  if (eventos.length === 0) return { novas: 0, gravadas: [] };

  const contasComPais = [...new Set(eventos.filter((e) => e.contaId && e.pais).map((e) => e.contaId as string))];
  const guardados = contasComPais.length
    ? await tx.deteccaoUltimoLogin.findMany({ where: { contaId: { in: contasComPais } }, select: { contaId: true, ocorridoEm: true, pais: true } })
    : [];
  const ultimos = new Map<string, UltimoLogin>(guardados.map((u) => [u.contaId, u]));

  const { deteccoes, ultimos: novosUltimos } = avaliarDeteccoes(eventos, ultimos);

  let novas = 0;
  let gravadas: { id: string; regra: string; severidade: Severidade }[] = [];
  if (deteccoes.length) {
    const comJanela = deteccoes.filter((d) => d.contaId && janelaDeSupressao(REGRAS_DETECCAO.find((r) => r.id === d.regra)) > 0);
    let existentes: { regra: string; chave: string; contaId: string | null; ocorridaEm: Date }[] = [];
    if (comJanela.length) {
      const maiorJanela = Math.max(...REGRAS_DETECCAO.map(janelaDeSupressao));
      const desde = new Date(Math.min(...comJanela.map((d) => d.ocorridaEm.getTime())) - maiorJanela);
      // Só as colunas que o coletor pode ler (grant por coluna): nada de evidência nem triagem.
      existentes = await tx.deteccao.findMany({
        where: { regra: { in: [...new Set(comJanela.map((d) => d.regra))] }, contaId: { in: [...new Set(comJanela.map((d) => d.contaId as string))] }, ocorridaEm: { gte: desde } },
        select: { regra: true, chave: true, contaId: true, ocorridaEm: true },
      });
    }
    const gravar = suprimirRepetidas(deteccoes, existentes);
    if (gravar.length) {
      const r = await tx.deteccao.createMany({
        data: gravar.map((d) => ({
          organizacaoId,
          regra: d.regra,
          chave: [...d.chave].slice(0, 300).join(""),
          severidade: d.severidade,
          titulo: [...d.titulo].slice(0, 300).join(""),
          contaId: d.contaId,
          conectorId: d.conectorId,
          ocorridaEm: d.ocorridaEm,
          detalhes: limitarEvidencia(d.detalhes) as Prisma.InputJsonValue,
        })),
        skipDuplicates: true,
      });
      novas = r.count;
      // Ids para enfileirar os alertas (o coletor lê só id, regra e chave). Uma que já existia
      // (coleta sobreposta) volta também, mas a fila não duplica o alerta da mesma detecção.
      // Regra + chave: o mesmo evento pode disparar duas regras (ex.: o login que fecha a força
      // bruta também é a viagem impossível), com a mesma chave.
      const chaveDe = (regra: string, chave: string) => `${regra}|${[...chave].slice(0, 300).join("")}`;
      const porChave = new Map(gravar.map((d) => [chaveDe(d.regra, d.chave), d]));
      const ids = await tx.deteccao.findMany({
        where: { regra: { in: [...new Set(gravar.map((d) => d.regra))] }, chave: { in: [...new Set(gravar.map((d) => [...d.chave].slice(0, 300).join("")))] } },
        select: { id: true, regra: true, chave: true },
      });
      gravadas = ids.flatMap((x) => {
        const d = porChave.get(chaveDe(x.regra, x.chave));
        return d ? [{ id: x.id, regra: x.regra, severidade: d.severidade }] : [];
      });
    }
  }

  // Último login por conta em lote (uma instrução por bloco, não uma por conta); nunca regride.
  for (let i = 0; i < novosUltimos.length; i += 1000) {
    const bloco = novosUltimos.slice(i, i + 1000);
    await tx.$executeRaw`
      INSERT INTO deteccao_ultimo_login (organizacao_id, conta_id, ocorrido_em, pais)
      SELECT ${organizacaoId}::uuid, c, o, p
        FROM unnest(${bloco.map((u) => u.contaId)}::uuid[], ${bloco.map((u) => u.ocorridoEm)}::timestamptz[], ${bloco.map((u) => u.pais)}::text[]) AS t(c, o, p)
      ON CONFLICT (organizacao_id, conta_id) DO UPDATE
        SET ocorrido_em = EXCLUDED.ocorrido_em, pais = EXCLUDED.pais
        WHERE deteccao_ultimo_login.ocorrido_em < EXCLUDED.ocorrido_em`;
  }
  return { novas, gravadas };
}
