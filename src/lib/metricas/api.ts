/**
 * Autenticação da API de métricas (/api/v1) por token de API.
 *
 * Sem sessão e sem cookie: só o cabeçalho Authorization: Bearer gwm_... Resposta genérica para
 * token ausente, malformado, inexistente, revogado ou vencido (não diz qual).
 *
 * Limites (achados M3 e B1 da revisão):
 *  - antes do banco: um disjuntor GLOBAL de tokens bem formados e recusados (enxurrada de tokens
 *    inventados não chega a ocupar o pool do banco). Aberto, só passam tokens que deram certo nas
 *    últimas 48 horas;
 *  - depois do banco: limite por token resolvido (tokenId), então ninguém esgota a cota de outro
 *    só conhecendo o prefixo.
 * As chaves em memória são finitas: uma global e uma por token válido.
 */
import "server-only";
import { NextResponse } from "next/server";
import { resolverTokenApi } from "@/lib/db/prisma";
import { consumir, temSaldo } from "@/lib/rate-limit";
import { log } from "@/lib/log";
import { hashDoToken, tokenDoCabecalho } from "./token";

export const CABECALHOS_API = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } as const;

export function erroApi(mensagem: string, status: number, extra: Record<string, string> = {}): NextResponse {
  return NextResponse.json({ erro: mensagem }, { status, headers: { ...CABECALHOS_API, ...extra } });
}

/** Por token: 30 consultas por hora (o GRCWeb sincroniza uma vez por dia, até três consultas: catálogo, métricas e revisões). */
export const LIMITE_TOKEN = { limite: 30, janelaMs: 60 * 60_000 };
/**
 * Disjuntor global: 600 tokens bem formados e recusados pelo banco por minuto. Formato inválido
 * nem chega ao banco e não conta (ruído de scanner não derruba a integração de ninguém).
 */
export const LIMITE_RECUSAS = { limite: 600, janelaMs: 60_000 };

// Hashes que deram certo nas últimas 48 horas (no máximo 1000): passam mesmo com o disjuntor aberto.
// O GRCWeb sincroniza uma vez por dia, então continua na lista.
const conhecidos = new Map<string, number>();
const MAXIMO_CONHECIDOS = 1000;

function lembrar(chave: string) {
  if (conhecidos.size >= MAXIMO_CONHECIDOS) {
    const agora = Date.now();
    for (const [k, ate] of conhecidos) if (ate < agora) conhecidos.delete(k);
    if (conhecidos.size >= MAXIMO_CONHECIDOS) return;
  }
  conhecidos.set(chave, Date.now() + 48 * 3_600_000);
}

export type AcessoToken = { ok: true; tokenId: string; organizacaoId: string; prefixo: string } | { ok: false; resposta: NextResponse };

export async function exigirToken(req: Request): Promise<AcessoToken> {
  const negado = erroApi("Token inválido.", 401, { "WWW-Authenticate": 'Bearer realm="governorweb", error="invalid_token"' });
  const token = tokenDoCabecalho(req.headers.get("authorization"));
  if (!token) return { ok: false, resposta: negado };
  const hash = hashDoToken(token);
  const chave = hash.toString("base64url");
  const conhecido = (conhecidos.get(chave) ?? 0) > Date.now();
  if (!conhecido && !temSaldo("api-v1:recusas", LIMITE_RECUSAS.limite)) {
    return { ok: false, resposta: erroApi("Muitas consultas. Tente mais tarde.", 429, { "Retry-After": "60" }) };
  }
  try {
    const r = await resolverTokenApi(hash);
    if (!r) {
      conhecidos.delete(chave);
      consumir("api-v1:recusas", LIMITE_RECUSAS.limite, LIMITE_RECUSAS.janelaMs);
      return { ok: false, resposta: negado };
    }
    lembrar(chave);
    const limite = consumir(`api-v1:token:${r.tokenId}`, LIMITE_TOKEN.limite, LIMITE_TOKEN.janelaMs);
    if (!limite.permitido) return { ok: false, resposta: erroApi("Muitas consultas. Tente mais tarde.", 429, { "Retry-After": String(limite.tentarEmSegundos) }) };
    return { ok: true, ...r };
  } catch (e) {
    log.erro("falha ao resolver token de API", { erro: e instanceof Error ? e.name : "desconhecido" });
    return { ok: false, resposta: erroApi("Erro interno.", 500) };
  }
}
