/**
 * Cadastro de conector (ADMIN). Guarda só identificadores e configuração NÃO secreta;
 * a credencial de acesso é da plataforma (certificado ou service account no Key Vault).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { erro, erroInterno, exigirApi, lerCorpo } from "@/lib/api";
import { organizacaoDevOpsValida } from "@/lib/coleta/devops/cliente";

/** Domínio DNS: dois ou mais rótulos de letras, números e hífen; o último só letras. */
function dominioValido(d: string): boolean {
  const rotulos = d.split(".");
  return (
    rotulos.length >= 2 &&
    rotulos.every((r) => r.length >= 1 && r.length <= 63 && /^[a-z0-9-]+$/.test(r) && !r.startsWith("-") && !r.endsWith("-")) &&
    /^[a-z]{2,}$/.test(rotulos.at(-1) ?? "")
  );
}

const esquema = z.discriminatedUnion("tipo", [
  z.object({
    tipo: z.literal("MICROSOFT"),
    nome: z.string().trim().min(1, "Informe o nome.").max(200),
    tenantId: z.string().trim().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Informe o ID do tenant (GUID)."),
  }),
  z.object({
    tipo: z.literal("GOOGLE"),
    nome: z.string().trim().min(1, "Informe o nome.").max(200),
    dominio: z.string().trim().toLowerCase().min(3).max(253).refine(dominioValido, "Domínio inválido."),
    adminDelegado: z.string().trim().toLowerCase().email("E-mail do administrador inválido.").max(320),
  }),
  z.object({
    tipo: z.literal("AZURE_DEVOPS"),
    nome: z.string().trim().min(1, "Informe o nome.").max(200),
    organizacao: z.string().trim().toLowerCase().refine(organizacaoDevOpsValida, "Nome da organização inválido (o que vem depois de dev.azure.com/)."),
    tenantId: z.string().trim().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Informe o ID do tenant (GUID) ligado à organização."),
  }),
]);

export async function POST(req: Request) {
  const acesso = await exigirApi(req);
  if (!acesso.ok) return acesso.resposta;
  const corpo = await lerCorpo(req, esquema);
  if (!corpo.ok) return corpo.resposta;
  const d = corpo.dados;

  if (d.tipo === "GOOGLE" && !d.adminDelegado.endsWith(`@${d.dominio}`)) {
    return erro("O administrador delegado precisa ser do mesmo domínio.", 400);
  }

  try {
    const conector = await comOrganizacao(acesso.sessao, async (tx) => {
      const criado = await tx.conector.create({
        data: {
          organizacaoId: acesso.sessao.organizacaoId,
          tipo: d.tipo,
          nome: d.nome,
          identificadorExterno: d.tipo === "MICROSOFT" ? d.tenantId.toLowerCase() : d.tipo === "GOOGLE" ? d.dominio : d.organizacao,
          configuracao:
            d.tipo === "GOOGLE" ? { adminDelegado: d.adminDelegado } : d.tipo === "AZURE_DEVOPS" ? { tenantId: d.tenantId.toLowerCase() } : {},
        },
        select: { id: true },
      });
      await registrarAuditoria(tx, {
        organizacaoId: acesso.sessao.organizacaoId,
        operadorId: acesso.sessao.operadorId,
        acao: "CONECTOR_CRIADO",
        alvoTipo: "conector",
        alvoId: criado.id,
        detalhes: { tipo: d.tipo, nome: d.nome },
      });
      return criado;
    });
    return NextResponse.json({ id: conector.id }, { status: 201 });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") return erro("Esta fonte já está cadastrada.", 409);
    return erroInterno("POST /api/conectores", e);
  }
}
