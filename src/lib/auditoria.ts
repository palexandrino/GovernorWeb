/**
 * Registro no log de auditoria da plataforma.
 *
 * O banco define sequência, horário e hashes (trigger `auditoria_encadear`).
 * Aqui só validamos e enviamos o conteúdo, sem dados sensíveis.
 */
import "server-only";
import { z } from "zod";
import type { TransacaoOrganizacao } from "@/lib/db/prisma";

// Login, MFA e sessão vão para evento_seguranca (registrarEventoSeguranca), não para esta trilha.
// Cada ação tem dono no banco (policy de inserção por role; teste em papeis.db.test.ts).
export const ACOES_AUDITORIA = [
  "ORGANIZACAO_SELECIONADA",
  "CONECTOR_CRIADO",
  "CONECTOR_RECUSADO",
  "IDENTIFICADOR_AUTORIZADO",
  "IDENTIFICADOR_REVOGADO",
  "CONECTOR_AGENDAMENTO_ALTERADO",
  "CONECTOR_REMOVIDO",
  "COLETA_SOLICITADA",
  "COLETA_CONCLUIDA",
  "COLETA_FALHOU",
  "CONECTOR_TESTADO",
  "PESSOA_VINCULADA",
  "ACESSO_TIMELINE_ALTERADO",
  "RETENCAO_ALTERADA",
  "TIMELINE_CONSULTADA",
  "EXPORTACAO_GERADA",
  "TOKEN_API_CRIADO",
  "TOKEN_API_REVOGADO",
  "METRICAS_CONSULTADAS",
  "DETECCAO_TRIADA",
  "DETECCOES_CONSULTADAS",
  "REVISAO_ABERTA",
  "REVISAO_DECIDIDA",
  "REVISAO_ENCERRADA",
] as const;

const esquemaRegistro = z.object({
  organizacaoId: z.uuid(),
  operadorId: z.uuid().nullable(),
  acao: z.enum(ACOES_AUDITORIA),
  alvoTipo: z.string().max(100).optional(),
  alvoId: z.string().max(255).optional(),
  // Detalhes curtos e estruturados. Nunca token, segredo ou conteúdo de evento coletado.
  detalhes: z.record(z.string().max(60), z.union([z.string().max(500), z.number(), z.boolean(), z.null()])).default({}),
  ip: z.union([z.ipv4(), z.ipv6()]).optional(),
});

export type RegistroAuditoriaEntrada = z.input<typeof esquemaRegistro>;

/** Precisa rodar dentro de `comOrganizacao`, para a RLS aceitar a inserção. */
export async function registrarAuditoria(tx: TransacaoOrganizacao, entrada: RegistroAuditoriaEntrada): Promise<void> {
  const r = esquemaRegistro.parse(entrada);
  await tx.$executeRaw`
    INSERT INTO registro_auditoria
      (organizacao_id, operador_id, acao, alvo_tipo, alvo_id, detalhes, ip, seq, criado_em, hash_anterior, hash)
    VALUES
      (${r.organizacaoId}::uuid, ${r.operadorId}::uuid, ${r.acao}, ${r.alvoTipo ?? null}, ${r.alvoId ?? null},
       ${JSON.stringify(r.detalhes)}::jsonb, ${r.ip ?? null}::inet, 0, now(), '\\x'::bytea, '\\x'::bytea)`;
}
