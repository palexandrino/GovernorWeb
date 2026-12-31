/**
 * Documento da âncora externa da cadeia de auditoria (formato versionado `gw-ancora-v1`).
 *
 * Leva só o que a verificação precisa: organização, sequência, hash e horários. Nunca o
 * conteúdo do log. A sequência vai como texto para não perder precisão (bigint).
 */
import { z } from "zod";

export const VERSAO_ANCORA = "gw-ancora-v1";

export const esquemaDocumentoAncora = z.object({
  versao: z.literal(VERSAO_ANCORA),
  organizacaoId: z.uuid(),
  seq: z.string().regex(/^[1-9]\d{0,18}$/),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  cabecaEm: z.iso.datetime(),
  exportadaEm: z.iso.datetime(),
});

export type DocumentoAncora = z.infer<typeof esquemaDocumentoAncora>;

export interface CabecaAuditoria {
  organizacaoId: string;
  seq: bigint;
  hash: Uint8Array;
  cabecaEm: Date;
}

export function montarDocumento(c: CabecaAuditoria, agora: Date): DocumentoAncora {
  return esquemaDocumentoAncora.parse({
    versao: VERSAO_ANCORA,
    organizacaoId: c.organizacaoId,
    seq: c.seq.toString(),
    hash: Buffer.from(c.hash).toString("hex"),
    cabecaEm: c.cabecaEm.toISOString(),
    exportadaEm: agora.toISOString(),
  });
}

/**
 * Lê âncoras de um texto (JSON, JSONL ou export do Log Analytics). Aceita o documento puro
 * ou a linha de log do coletor (`{"mensagem":"âncora de auditoria","contexto":{"ancora":{...}}}`).
 * Linhas que não são âncora são ignoradas; âncoras malformadas contam como inválidas.
 */
export function extrairAncoras(texto: string): { ancoras: DocumentoAncora[]; invalidas: number } {
  const ancoras: DocumentoAncora[] = [];
  let invalidas = 0;
  const candidatos: unknown[] = [];
  const inteiro = texto.trim();
  if (inteiro.startsWith("[")) {
    try {
      candidatos.push(...(JSON.parse(inteiro) as unknown[]));
    } catch {
      invalidas++;
    }
  } else {
    for (const linha of inteiro.split(/\r?\n/)) {
      if (!linha.trim()) continue;
      try {
        candidatos.push(JSON.parse(linha));
      } catch {
        // Linha que não é JSON (cabeçalho de CSV, por exemplo): não é âncora.
      }
    }
  }
  // Export do Log Analytics (az monitor log-analytics query): a linha do log vem como texto num campo.
  for (const c of [...candidatos]) {
    if (!c || typeof c !== "object" || "versao" in c || "contexto" in c) continue;
    for (const v of Object.values(c)) {
      if (typeof v !== "string" || !v.trimStart().startsWith("{")) continue;
      try {
        candidatos.push(JSON.parse(v));
      } catch {
        // texto que não é JSON
      }
    }
  }
  for (const c of candidatos) {
    const bruto = (c as { contexto?: { ancora?: unknown } })?.contexto?.ancora ?? c;
    if (!bruto || typeof bruto !== "object" || (bruto as { versao?: unknown }).versao !== VERSAO_ANCORA) continue;
    const r = esquemaDocumentoAncora.safeParse(bruto);
    if (r.success) ancoras.push(r.data);
    else invalidas++;
  }
  return { ancoras, invalidas };
}
