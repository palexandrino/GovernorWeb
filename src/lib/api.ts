/**
 * Apoio às rotas de API do painel: origem, sessão, papel e respostas padronizadas.
 * Mensagens de erro são genéricas; detalhes ficam só no log da aplicação.
 */
import "server-only";
import { NextResponse } from "next/server";
import type { z } from "zod";
import { origemConfiavel, sessaoParaApi, type SessaoValida } from "@/lib/sessao";
import type { Papel } from "@/lib/auth";
import { log } from "@/lib/log";

export type ResultadoApi = { ok: true; sessao: SessaoValida } | { ok: false; resposta: NextResponse };

export function erro(mensagem: string, status: number): NextResponse {
  return NextResponse.json({ erro: mensagem }, { status, headers: { "Cache-Control": "no-store" } });
}

/** Rotas que alteram dados: exigem origem própria, sessão completa (MFA + organização) e o papel. */
export async function exigirApi(req: Request, papel: Papel = "ADMIN"): Promise<ResultadoApi> {
  if (!origemConfiavel(req)) return { ok: false, resposta: erro("Origem não permitida.", 403) };
  const sessao = await sessaoParaApi(papel);
  if (!sessao) return { ok: false, resposta: erro("Sem permissão.", 403) };
  return { ok: true, sessao };
}

export async function lerCorpo<T>(req: Request, esquema: z.ZodType<T>): Promise<{ ok: true; dados: T } | { ok: false; resposta: NextResponse }> {
  const texto = await req.text();
  if (texto.length > 10_000) return { ok: false, resposta: erro("Requisição grande demais.", 413) };
  let json: unknown;
  try {
    json = texto ? JSON.parse(texto) : {};
  } catch {
    return { ok: false, resposta: erro("JSON inválido.", 400) };
  }
  const r = esquema.safeParse(json);
  if (!r.success) return { ok: false, resposta: erro(r.error.issues[0]?.message ?? "Dados inválidos.", 400) };
  return { ok: true, dados: r.data };
}

export function erroInterno(contexto: string, e: unknown): NextResponse {
  log.erro("erro na API", { contexto, erro: e instanceof Error ? e.name : "desconhecido" });
  return erro("Erro interno.", 500);
}
