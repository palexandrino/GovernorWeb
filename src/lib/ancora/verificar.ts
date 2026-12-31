/**
 * Confere a cadeia de auditoria do banco contra âncoras guardadas fora dele.
 *
 * A cadeia é recalculada aqui, em Node, a partir das colunas brutas (cadeia.ts): nenhuma função
 * do schema da aplicação participa, porque a role dona pode trocá-las (achado C1). Para cada
 * organização:
 *  - a cadeia inteira precisa conferir (sequência contínua, hash anterior e hash de cada registro);
 *  - cada âncora precisa existir no banco com o mesmo hash (pega corte do fim e reescrita com
 *    hashes recalculados);
 *  - registros depois da âncora mais nova não podem estar sem âncora há mais que o limite
 *    (pega a ancoragem suprimida: achado A1);
 *  - organização com registros e sem nenhuma âncora é falha.
 *
 * Limite: o verificador prova a integridade do que o banco entregou a ele. Um banco inteiramente
 * controlado pelo atacante pode entregar ao verificador uma cópia diferente da que a tela mostra
 * (ver T6 em docs/threat-model.md).
 */
import type { DocumentoAncora } from "./documento";
import { conferirTrecho, HASH_INICIAL, LOTE_LINHAS, type EstadoCadeia, type LinhaAuditoria } from "./cadeia";

export interface LeitorCadeia {
  /** Tipo de registro_auditoria em pg_class ('r' = tabela comum). */
  tipoTabela(): Promise<string | null>;
  linhas(organizacaoId: string, depoisDe: bigint, limite: number): Promise<LinhaAuditoria[]>;
  /** Organizações com registros (função do banco: complementa a lista vinda das âncoras). */
  cabecas(): Promise<{ organizacaoId: string; seq: bigint }[]>;
}

export interface ResultadoVerificacao {
  organizacaoId: string;
  ancoras: number;
  maiorSeqAncorada: string | null;
  /** Registros conferidos (até a quebra, se houver). */
  registros: string;
  integra: boolean;
  problemas: string[];
}

/** Texto do problema de organização com registros e nenhuma âncora (a testemunha da web trata o prazo). */
export const PROBLEMA_SEM_ANCORA = "há registros e nenhuma âncora externa desta organização";

/** Registros sem âncora externa por mais que isso viram falha (o coletor exporta a cada hora). */
export const ATRASO_MAXIMO_PADRAO_MS = 3 * 3_600_000;

const ordenarSeq = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

export async function verificarAncoras(
  ancoras: DocumentoAncora[],
  leitor: LeitorCadeia,
  opcoes: { agora?: Date; atrasoMaximoMs?: number; somente?: string | null } = {},
): Promise<{ resultados: ResultadoVerificacao[]; problemasGerais: string[] }> {
  const agora = opcoes.agora ?? new Date();
  const atrasoMaximo = opcoes.atrasoMaximoMs ?? ATRASO_MAXIMO_PADRAO_MS;
  const problemasGerais: string[] = [];

  const tipo = await leitor.tipoTabela();
  if (tipo !== "r") problemasGerais.push(`registro_auditoria não é uma tabela comum no banco (tipo ${tipo ?? "ausente"})`);

  const porOrg = new Map<string, DocumentoAncora[]>();
  for (const a of ancoras) porOrg.set(a.organizacaoId, [...(porOrg.get(a.organizacaoId) ?? []), a]);
  for (const c of await leitor.cabecas()) if (!porOrg.has(c.organizacaoId)) porOrg.set(c.organizacaoId, []);

  const resultados: ResultadoVerificacao[] = [];
  for (const [org, lista] of [...porOrg.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (opcoes.somente && org !== opcoes.somente) continue;
    const problemas: string[] = [];

    // Uma âncora por sequência; hashes diferentes para a mesma sequência já é sinal de reescrita.
    const porSeq = new Map<string, string>();
    for (const a of lista) {
      const anterior = porSeq.get(a.seq);
      if (anterior && anterior !== a.hash) problemas.push(`duas âncoras com hashes diferentes para a sequência ${a.seq}`);
      else porSeq.set(a.seq, a.hash);
    }
    const seqsAncoradas = [...porSeq.keys()].map(BigInt).sort(ordenarSeq);
    const maiorAncorada = seqsAncoradas.length ? (seqsAncoradas[seqsAncoradas.length - 1] as bigint) : null;

    // Recalcula a cadeia inteira, em lotes, guardando só os hashes das sequências ancoradas.
    let estado: EstadoCadeia = { seq: 0n, hash: HASH_INICIAL };
    const calculados = new Map<string, string>();
    let primeiroSemAncoraEm: string | null = null;
    let quebrou = false;
    for (;;) {
      const lote = await leitor.linhas(org, estado.seq, LOTE_LINHAS);
      if (lote.length === 0) break;
      const r = conferirTrecho(estado, lote);
      if (!r.ok) {
        problemas.push(`a cadeia quebra na sequência ${r.quebra} (registro alterado, apagado ou fora de ordem)`);
        estado = r.estado;
        quebrou = true;
        break;
      }
      for (const l of lote) {
        if (porSeq.has(l.seq)) calculados.set(l.seq, l.hash);
        if (maiorAncorada !== null && primeiroSemAncoraEm === null && BigInt(l.seq) === maiorAncorada + 1n) primeiroSemAncoraEm = l.criado_em;
      }
      estado = r.estado;
      if (lote.length < LOTE_LINHAS) break;
    }

    if (lista.length === 0 && estado.seq > 0n) problemas.push(PROBLEMA_SEM_ANCORA);

    if (!quebrou) {
      for (const s of seqsAncoradas) {
        const seq = s.toString();
        const calculado = calculados.get(seq);
        if (s > estado.seq || calculado === undefined) problemas.push(`a sequência ${seq} ancorada não existe mais no banco (log cortado)`);
        else if (calculado !== porSeq.get(seq)) problemas.push(`a sequência ${seq} tem outro hash no banco (log reescrito)`);
      }
      if (maiorAncorada !== null && estado.seq > maiorAncorada && primeiroSemAncoraEm) {
        const desde = Date.parse(primeiroSemAncoraEm);
        if (agora.getTime() - desde > atrasoMaximo) {
          problemas.push(`${(estado.seq - maiorAncorada).toString()} registro(s) depois da sequência ${maiorAncorada.toString()} sem âncora externa desde ${primeiroSemAncoraEm} (ancoragem parada ou suprimida)`);
        }
      }
    }

    resultados.push({
      organizacaoId: org,
      ancoras: lista.length,
      maiorSeqAncorada: maiorAncorada?.toString() ?? null,
      registros: estado.seq.toString(),
      integra: problemas.length === 0,
      problemas,
    });
  }
  return { resultados, problemasGerais };
}
