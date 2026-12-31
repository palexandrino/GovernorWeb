/**
 * GET /api/v1/metricas — métricas da organização do token (ponte com o GRCWeb, M9).
 *
 * Só leitura e só agregados. Cada consulta entra na trilha de auditoria da organização
 * (METRICAS_CONSULTADAS), com o prefixo do token.
 */
import { NextResponse } from "next/server";
import { comOrganizacaoDeToken } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { calcularMetricas } from "@/lib/metricas/calcular";
import { CABECALHOS_API, erroApi, exigirToken } from "@/lib/metricas/api";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const acesso = await exigirToken(req);
  if (!acesso.ok) return acesso.resposta;
  try {
    const resposta = await comOrganizacaoDeToken(acesso, async (tx) => {
      const r = await calcularMetricas(tx, acesso.organizacaoId);
      await registrarAuditoria(tx, {
        organizacaoId: acesso.organizacaoId,
        operadorId: null,
        acao: "METRICAS_CONSULTADAS",
        alvoTipo: "TOKEN_API",
        alvoId: acesso.tokenId,
        detalhes: { token: acesso.prefixo, versaoCatalogo: r.versaoCatalogo, metricas: r.metricas.length },
      });
      return r;
    });
    return NextResponse.json(resposta, { headers: CABECALHOS_API });
  } catch (e) {
    log.erro("erro na API de métricas", { erro: e instanceof Error ? e.name : "desconhecido" });
    return erroApi("Erro interno.", 500);
  }
}
