/**
 * Testemunha da âncora na web (issue #52).
 *
 * O cartão de integridade lia só o que o coletor registrou no banco. Com o coletor comprometido,
 * ele poderia parar de ancorar, registrar âncora falsa ou plantar blob com hash forjado, e a tela
 * continuaria "em dia". Aqui a web, com a própria identidade e só leitura no container imutável:
 *  - lista as âncoras da organização direto do Blob (todas as versões, sem passar pelo coletor);
 *  - recalcula a cadeia em Node a partir das colunas brutas (mesmo verificador do coletor, sem
 *    funções do banco);
 *  - confere cada âncora contra a cadeia e acusa atraso, sobrescrita e exclusão.
 *
 * Limite (T6): um banco inteiramente controlado pelo atacante pode entregar à web uma cópia
 * diferente. Contra isso vale a verificação fora da plataforma (npm run auditoria:verificar).
 */
import { ErroAncora, ErroAncoraVolume, lerAncorasDoBlob, type LeituraBlob } from "./destinos";
import { ATRASO_MAXIMO_PADRAO_MS, PROBLEMA_SEM_ANCORA, verificarAncoras, type LeitorCadeia } from "./verificar";

export type SituacaoTestemunha = "INDISPONIVEL" | "SEM_REGISTROS" | "PENDENTE" | "CONFERE" | "NAO_CONFERE" | "FALHA_LEITURA";

export interface Testemunho {
  situacao: SituacaoTestemunha;
  conferidaEm: Date;
  ancoras: number;
  maiorSeqAncorada: string | null;
  registros: string;
  /** Motivos em português, sem dados de pessoa (sequências, hashes e nomes de blob). */
  problemas: string[];
}

export interface DependenciasTestemunha {
  /** URL do container da âncora (GW_ANCORA_BLOB_URL). Sem ela, a testemunha fica indisponível. */
  url?: string;
  /** Client ID da identidade gerenciada da web (GW_AZURE_CLIENT_ID). */
  clientId?: string;
  leitor: LeitorCadeia;
  lerAncoras?: (url: string, opcoes: { clientId?: string; prefixo: string; maxBlobs: number; cancelado: () => boolean }) => Promise<LeituraBlob>;
  agora?: () => Date;
  /** Prazo total da conferência (padrão 8 s). Passou disso: "não foi possível conferir", e o trabalho para. */
  prazoMs?: number;
  /** Teto de registros recalculados na tela (padrão 500 mil); acima, a conferência fica para o comando. */
  maxRegistros?: number;
}

const MAX_PROBLEMAS = 20;
const PRAZO_PADRAO_MS = 8_000;
const MAX_REGISTROS_PADRAO = 500_000;
// Uma âncora por hora por organização dá menos de 9 mil por ano; muito acima disso é volume anormal.
const MAX_BLOBS = 50_000;

class ErroLimiteTestemunha extends Error {}

export async function testemunhar(organizacaoId: string, deps: DependenciasTestemunha): Promise<Testemunho> {
  const agora = deps.agora?.() ?? new Date();
  const vazio = { conferidaEm: agora, ancoras: 0, maiorSeqAncorada: null, registros: "0", problemas: [] };
  if (!deps.url) return { situacao: "INDISPONIVEL", ...vazio };
  // Prazo total: a tela não espera indefinidamente, e o trabalho em andamento para no próximo lote.
  let cancelado = false;
  let relogio: ReturnType<typeof setTimeout> | undefined;
  const prazo = new Promise<never>((_, rejeitar) => {
    relogio = setTimeout(() => {
      cancelado = true;
      rejeitar(new ErroLimiteTestemunha("a conferência passou do tempo limite; tente de novo ou rode a verificação completa"));
    }, deps.prazoMs ?? PRAZO_PADRAO_MS);
  });
  const maxRegistros = deps.maxRegistros ?? MAX_REGISTROS_PADRAO;
  let lidos = 0;
  const leitor: LeitorCadeia = {
    tipoTabela: () => deps.leitor.tipoTabela(),
    cabecas: () => deps.leitor.cabecas(),
    async linhas(org, depoisDe, limite) {
      if (cancelado) throw new ErroLimiteTestemunha("conferência cancelada");
      const lote = await deps.leitor.linhas(org, depoisDe, limite);
      lidos += lote.length;
      if (lidos > maxRegistros) throw new ErroLimiteTestemunha(`a trilha tem mais de ${maxRegistros} registros: a conferência na tela não cobre esse volume; use npm run auditoria:verificar`);
      return lote;
    },
  };
  try {
    const trabalho = conferir(organizacaoId, deps, leitor, agora, () => cancelado);
    // Se o prazo vencer antes, o trabalho ainda termina (cancelado no próximo lote) e não pode virar rejeição solta.
    trabalho.catch(() => undefined);
    return await Promise.race([trabalho, prazo]);
  } catch (erro) {
    // Volume anormal no armazenamento é sinal de ataque ao próprio Blob: não confere.
    if (erro instanceof ErroAncoraVolume) return { situacao: "NAO_CONFERE", ...vazio, problemas: [erro.message] };
    // Falha de leitura, prazo ou limite não são prova de adulteração: "não foi possível conferir".
    const motivo = erro instanceof ErroAncora || erro instanceof ErroLimiteTestemunha ? erro.message : "falha ao ler as âncoras ou a trilha";
    return { situacao: "FALHA_LEITURA", ...vazio, problemas: [motivo] };
  } finally {
    cancelado = true;
    clearTimeout(relogio);
  }
}

async function conferir(organizacaoId: string, deps: DependenciasTestemunha, leitor: LeitorCadeia, agora: Date, cancelado: () => boolean): Promise<Testemunho> {
  // O prefixo com a barra final impede casar outra organização que comece com o mesmo texto.
  const leitura = await (deps.lerAncoras ?? lerAncorasDoBlob)(deps.url as string, { clientId: deps.clientId || undefined, prefixo: `${organizacaoId}/`, maxBlobs: MAX_BLOBS, cancelado });
  const daOrganizacao = leitura.ancoras.filter((a) => a.organizacaoId === organizacaoId);
  const { resultados, problemasGerais } = await verificarAncoras(daOrganizacao, leitor, { somente: organizacaoId, agora });
  const r = resultados[0];
  let problemasDaCadeia = r?.problemas ?? [];
  const registros = r?.registros ?? "0";
  // Organização nova, sem nenhuma âncora ainda: dentro do prazo do coletor é "aguardando", não falha.
  let pendente = false;
  if (daOrganizacao.length === 0 && registros !== "0" && problemasDaCadeia.length === 1 && problemasDaCadeia[0] === PROBLEMA_SEM_ANCORA) {
    const [primeiro] = await leitor.linhas(organizacaoId, 0n, 1);
    if (primeiro && agora.getTime() - Date.parse(primeiro.criado_em) <= ATRASO_MAXIMO_PADRAO_MS) {
      problemasDaCadeia = [];
      pendente = true;
    }
  }
  const problemas = [...problemasGerais, ...leitura.anomalias, ...problemasDaCadeia].slice(0, MAX_PROBLEMAS);
  const situacao: SituacaoTestemunha = problemas.length ? "NAO_CONFERE" : pendente ? "PENDENTE" : registros === "0" && daOrganizacao.length === 0 ? "SEM_REGISTROS" : "CONFERE";
  return { situacao, conferidaEm: agora, ancoras: daOrganizacao.length, maiorSeqAncorada: r?.maiorSeqAncorada ?? null, registros, problemas };
}

// ─── Cache por organização ────────────────────────────────────────────────────
// Recalcular a cadeia a cada abertura da tela é desnecessário: o coletor exporta de hora em hora.

const TTL_MS = 10 * 60_000;
const TTL_FALHA_MS = 60_000;
const MAX_ENTRADAS = 500;
const cache = new Map<string, { expira: number; testemunho: Testemunho }>();
// Uma conferência por organização de cada vez: aberturas simultâneas da tela esperam a mesma.
const emAndamento = new Map<string, Promise<Testemunho>>();

export async function testemunharComCache(organizacaoId: string, deps: DependenciasTestemunha): Promise<Testemunho> {
  const atual = cache.get(organizacaoId);
  if (atual && atual.expira > Date.now()) return atual.testemunho;
  const andamento = emAndamento.get(organizacaoId);
  if (andamento) return andamento;
  const promessa = testemunhar(organizacaoId, deps)
    .then((testemunho) => {
      if (cache.size >= MAX_ENTRADAS && !cache.has(organizacaoId)) cache.delete(cache.keys().next().value as string);
      cache.set(organizacaoId, { expira: Date.now() + (testemunho.situacao === "FALHA_LEITURA" ? TTL_FALHA_MS : TTL_MS), testemunho });
      return testemunho;
    })
    .finally(() => emAndamento.delete(organizacaoId));
  emAndamento.set(organizacaoId, promessa);
  return promessa;
}

/** Só para testes. */
export function limparCacheTestemunha() {
  cache.clear();
  emAndamento.clear();
}
