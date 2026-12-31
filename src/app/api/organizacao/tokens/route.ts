/**
 * Tokens de API da ponte com o GRCWeb (ADMIN com MFA).
 * POST cria e devolve o token uma única vez; o banco guarda só o hash.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erro, erroInterno, exigirApi, lerCorpo } from "@/lib/api";
import { consumir } from "@/lib/rate-limit";
import { gerarToken, VALIDADES_TOKEN } from "@/lib/metricas/token";

const esquema = z.strictObject({
  nome: z.string().trim().min(1, "Informe um nome.").max(80, "Nome com até 80 caracteres."),
  validadeDias: z.literal(VALIDADES_TOKEN, "Validade inválida."),
});

/** Mais que isso ativos por organização é sinal de token esquecido por aí. */
const MAXIMO_ATIVOS = 10;

export async function POST(req: Request) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  if (!consumir(`token-api:${acesso.sessao.operadorId}`, 10, 60 * 60_000).permitido) return erro("Muitos tokens criados seguidos. Aguarde.", 429);
  const corpo = await lerCorpo(req, esquema);
  if (!corpo.ok) return corpo.resposta;
  const { sessao } = acesso;
  try {
    const novo = gerarToken();
    const criado = await comOrganizacao(sessao, async (tx) => {
      // Serializa criações da mesma organização: o limite de ativos vale mesmo com pedidos simultâneos.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('token_api:' || ${sessao.organizacaoId}, 0))`;
      const ativos = await tx.tokenApi.count({ where: { revogadoEm: null, expiraEm: { gt: new Date() } } });
      if (ativos >= MAXIMO_ATIVOS) return null;
      const [linha] = await tx.$queryRaw<{ id: string; expira_em: Date }[]>`
        INSERT INTO token_api (organizacao_id, nome, prefixo, hash, criado_por, expira_em)
        VALUES (${sessao.organizacaoId}::uuid, ${corpo.dados.nome}, ${novo.prefixo}, ${novo.hash}::bytea, ${sessao.operadorId}::uuid,
                now() + make_interval(days => ${corpo.dados.validadeDias}::int))
        RETURNING id, expira_em`;
      if (!linha) throw new Error("token não criado");
      await registrarAuditoria(tx, {
        organizacaoId: sessao.organizacaoId,
        operadorId: sessao.operadorId,
        acao: "TOKEN_API_CRIADO",
        alvoTipo: "TOKEN_API",
        alvoId: linha.id,
        detalhes: { prefixo: novo.prefixo, nome: corpo.dados.nome, validadeDias: corpo.dados.validadeDias },
      });
      return linha;
    });
    if (!criado) return erro(`Limite de ${MAXIMO_ATIVOS} tokens ativos. Revogue um antes de criar outro.`, 409);
    return NextResponse.json(
      { id: criado.id, prefixo: novo.prefixo, token: novo.token, expiraEm: criado.expira_em.toISOString() },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return erroInterno("POST /api/organizacao/tokens", e);
  }
}
