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
import { ehRecusaDeAutorizacao } from "@/lib/db/erros";
import { dominioValido, GUID } from "@/lib/conectores/identificador";
import { log } from "@/lib/log";

const esquema = z.discriminatedUnion("tipo", [
  z.object({
    tipo: z.literal("MICROSOFT"),
    nome: z.string().trim().min(1, "Informe o nome.").max(200),
    tenantId: z.string().trim().regex(GUID, "Informe o ID do tenant (GUID)."),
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
    tenantId: z.string().trim().regex(GUID, "Informe o ID do tenant (GUID) ligado à organização."),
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

  const identificadorExterno = d.tipo === "MICROSOFT" ? d.tenantId.toLowerCase() : d.tipo === "GOOGLE" ? d.dominio : d.organizacao;
  try {
    const conector = await comOrganizacao(acesso.sessao, async (tx) => {
      const criado = await tx.conector.create({
        data: {
          organizacaoId: acesso.sessao.organizacaoId,
          tipo: d.tipo,
          nome: d.nome,
          identificadorExterno,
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
    if (ehRecusaDeAutorizacao(e)) {
      // Resposta igual exista ou não o identificador em outra organização (não confirma a existência).
      // A tentativa fica na auditoria da organização que tentou.
      await comOrganizacao(acesso.sessao, (tx) =>
        registrarAuditoria(tx, {
          organizacaoId: acesso.sessao.organizacaoId,
          operadorId: acesso.sessao.operadorId,
          acao: "CONECTOR_RECUSADO",
          alvoTipo: "identificador_externo",
          alvoId: `${d.tipo}:${identificadorExterno}`.slice(0, 255),
          detalhes: { tipo: d.tipo, motivo: "sem autorização do operador da plataforma" },
        }),
      ).catch((falha: unknown) => log.erro("falha ao auditar conector recusado", { erro: falha instanceof Error ? falha.name : "desconhecido" }));
      return erro("Esta fonte não está autorizada para a sua organização. Peça ao operador da plataforma para autorizá-la.", 403);
    }
    // Duplicidade passou pelo trigger, então o identificador está autorizado para esta organização:
    // ou já existe aqui, ou sobrou o conector da organização anterior depois de uma transferência
    // (o operador precisa removê-lo, ver docs/onboarding.md 3.1). Nos dois casos, nada vaza para fora.
    if ((e as { code?: string })?.code === "P2002") return erro("Esta fonte já está cadastrada.", 409);
    return erroInterno("POST /api/conectores", e);
  }
}
