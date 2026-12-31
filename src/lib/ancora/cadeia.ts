/**
 * Recálculo da cadeia de auditoria FORA do banco (achado C1 da revisão da v0.2.0-alpha.7).
 *
 * A role dona pode trocar qualquer função de `public` (inclusive auditoria_verificar_cadeia e
 * auditoria_texto_canonico). Por isso a verificação contra as âncoras não chama função nenhuma do
 * schema da aplicação: lê as colunas brutas com casts nativos do PostgreSQL (`search_path` só com
 * pg_catalog), monta aqui o texto canônico `gw-auditoria-v1` e calcula o SHA-256 em Node.
 *
 * O texto canônico reproduz `jsonb_build_array(...)::text` da migração da fundação: elementos
 * separados por ", ", strings no escape JSON do PostgreSQL (o mesmo do JSON.stringify para texto
 * válido), números e `detalhes` como o próprio banco os escreve (`detalhes::text`). Um teste de
 * banco compara este cálculo com o do trigger em registros com acento, aspas, nulos e IP.
 */
import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";

export const HASH_INICIAL = "0".repeat(64);

/** Colunas lidas sem função do schema da aplicação (ver SQL_LINHAS). */
export interface LinhaAuditoria {
  id: string;
  organizacao_id: string;
  seq: string;
  criado_em: string;
  operador_id: string | null;
  acao: string;
  alvo_tipo: string | null;
  alvo_id: string | null;
  detalhes: string;
  ip: string | null;
  hash_anterior: string;
  hash: string;
}

/**
 * Leitura em lotes, em ordem de sequência. Só casts e funções do pg_catalog, nomes qualificados e
 * filtro explícito pela organização (além da RLS). Rodar numa transação com
 * `set_config('search_path', 'pg_catalog', true)` (CONFIGURAR_SESSAO). Para o `pg`, use
 * `{ text: q.text, values: q.values }`.
 */
export function sqlLinhas(organizacaoId: string, depoisDe: bigint, limite: number): Prisma.Sql {
  return Prisma.sql`
  SELECT r.id::text AS id, r.organizacao_id::text AS organizacao_id, r.seq::text AS seq,
         pg_catalog.to_char(r.criado_em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS criado_em,
         r.operador_id::text AS operador_id, r.acao, r.alvo_tipo, r.alvo_id, r.detalhes::text AS detalhes,
         r.ip::text AS ip, pg_catalog.encode(r.hash_anterior, 'hex') AS hash_anterior, pg_catalog.encode(r.hash, 'hex') AS hash
    FROM public.registro_auditoria r
   WHERE r.organizacao_id = ${organizacaoId}::uuid AND r.seq > ${depoisDe.toString()}::bigint
   ORDER BY r.seq
   LIMIT ${limite}::int`;
}

/** Sessão da leitura: só pg_catalog no search_path e a organização na RLS. */
export function sqlConfigurarSessao(organizacaoId: string): Prisma.Sql {
  return Prisma.sql`SELECT pg_catalog.set_config('search_path', 'pg_catalog', true), pg_catalog.set_config('app.org_id', ${organizacaoId}, true)`;
}

/** registro_auditoria precisa ser tabela comum (não view nem tabela estrangeira trocada pela dona). */
export const SQL_TIPO_TABELA = Prisma.sql`SELECT c.relkind::text AS tipo FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'registro_auditoria'`;

export const LOTE_LINHAS = 5_000;

const textoJson = (v: string | null) => (v === null ? "null" : JSON.stringify(v));

export function textoCanonico(l: LinhaAuditoria): string {
  return `[${[
    textoJson("gw-auditoria-v1"),
    textoJson(l.id),
    textoJson(l.organizacao_id),
    l.seq,
    textoJson(l.criado_em),
    textoJson(l.operador_id),
    textoJson(l.acao),
    textoJson(l.alvo_tipo),
    textoJson(l.alvo_id),
    l.detalhes,
    textoJson(l.ip),
  ].join(", ")}]`;
}

export function hashDaLinha(hashAnteriorHex: string, l: LinhaAuditoria): string {
  return createHash("sha256").update(Buffer.from(hashAnteriorHex, "hex")).update(textoCanonico(l), "utf8").digest("hex");
}

export interface EstadoCadeia {
  /** Última sequência conferida e o hash dela. */
  seq: bigint;
  hash: string;
}

/**
 * Confere um trecho da cadeia a partir de `inicio` (sequência e hash já confiáveis). Devolve o
 * novo estado, ou a primeira sequência onde a cadeia quebra (lacuna, hash anterior ou hash).
 */
export function conferirTrecho(inicio: EstadoCadeia, linhas: LinhaAuditoria[]): { ok: true; estado: EstadoCadeia; hashes: Map<string, string> } | { ok: false; quebra: string; estado: EstadoCadeia } {
  let { seq, hash } = inicio;
  const hashes = new Map<string, string>();
  for (const l of linhas) {
    const atual = BigInt(l.seq);
    if (atual !== seq + 1n || l.hash_anterior !== hash || hashDaLinha(hash, l) !== l.hash) return { ok: false, quebra: l.seq, estado: { seq, hash } };
    seq = atual;
    hash = l.hash;
    hashes.set(l.seq, l.hash);
  }
  return { ok: true, estado: { seq, hash }, hashes };
}
