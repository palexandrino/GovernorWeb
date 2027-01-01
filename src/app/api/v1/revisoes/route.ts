/**
 * GET /api/v1/revisoes — revisões de acesso encerradas da organização do token (ponte com o
 * GRCWeb, M9). Mesmo token só leitura das métricas; só agregados (sem login, nome de pessoa ou
 * motivo). Cada consulta entra na trilha de auditoria da organização, com o prefixo do token.
 */
import { NextResponse } from "next/server";
import { comOrganizacaoDeToken } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { CABECALHOS_API, erroApi, exigirToken } from "@/lib/metricas/api";
import { resumoRevisoesEncerradas } from "@/lib/revisao/api";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const acesso = await exigirToken(req);
  if (!acesso.ok) return acesso.resposta;
  try {
    const resposta = await comOrganizacaoDeToken(acesso, async (tx) => {
      const r = await resumoRevisoesEncerradas(tx);
      await registrarAuditoria(tx, {
        organizacaoId: acesso.organizacaoId,
        operadorId: null,
        acao: "METRICAS_CONSULTADAS",
        alvoTipo: "TOKEN_API",
        alvoId: acesso.tokenId,
        detalhes: { token: acesso.prefixo, recurso: "revisoes", versao: r.versao, revisoes: r.revisoes.length },
      });
      return r;
    });
    return NextResponse.json(resposta, { headers: CABECALHOS_API });
  } catch (e) {
    log.erro("erro na API de revisões", { erro: e instanceof Error ? e.name : "desconhecido" });
    return erroApi("Erro interno.", 500);
  }
}
