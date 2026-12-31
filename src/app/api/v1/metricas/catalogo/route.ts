/** GET /api/v1/metricas/catalogo — definição das métricas (código, unidade, limiar sugerido, referências). */
import { NextResponse } from "next/server";
import { CATALOGO, VERSAO_CATALOGO } from "@/lib/metricas/catalogo";
import { CABECALHOS_API, exigirToken } from "@/lib/metricas/api";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const acesso = await exigirToken(req);
  if (!acesso.ok) return acesso.resposta;
  return NextResponse.json({ versaoCatalogo: VERSAO_CATALOGO, metricas: CATALOGO }, { headers: CABECALHOS_API });
}
