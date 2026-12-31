/**
 * Testes de banco com as duas roles da aplicação (issue #52).
 *
 * DATABASE_URL          → governorweb_app (web)
 * DATABASE_URL_COLETOR  → governorweb_coletor (processo coletor)
 *
 * `comoColetor` troca a DATABASE_URL só durante `fn`: as funções de src/lib/db/prisma.ts
 * escolhem o cliente pela URL vigente, então o código do coletor roda com a role dele,
 * como em produção. Os testes de um arquivo rodam em sequência (fileParallelism: false).
 */
import { Pool } from "pg";

export function urlColetor(): string {
  const url = process.env.DATABASE_URL_COLETOR;
  if (!url) throw new Error("Defina DATABASE_URL_COLETOR (role governorweb_coletor) para os testes de banco.");
  return url;
}

export function poolColetor(max = 2): Pool {
  return new Pool({ connectionString: urlColetor(), max });
}

export async function comoColetor<T>(fn: () => Promise<T>): Promise<T> {
  const anterior = process.env.DATABASE_URL;
  process.env.DATABASE_URL = urlColetor();
  try {
    return await fn();
  } finally {
    process.env.DATABASE_URL = anterior;
  }
}
