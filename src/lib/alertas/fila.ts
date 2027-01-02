/**
 * Fila de saída (outbox) dos alertas. O coletor enfileira na mesma transação da coleta: se a coleta
 * falhar, nada é enfileirado; se a entrega falhar, a coleta não é afetada. Uma linha por canal, com
 * tentativas próprias: o SIEM fora do ar não segura o e-mail.
 */
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import type { Severidade } from "@/lib/postura/regras";
import { atingeSeveridade, type ConfigAlertas } from "./config";

export interface ItemAlerta {
  origem: "DETECCAO" | "MUDANCA";
  referenciaId: string;
  categoria: string;
  severidade: Severidade;
}

export async function enfileirarAlertas(tx: TransacaoOrganizacao, organizacaoId: string, itens: readonly ItemAlerta[], config: ConfigAlertas | null): Promise<number> {
  if (!config) return 0;
  const data = config.canais.flatMap((c) =>
    itens.filter((i) => atingeSeveridade(i.severidade, c.severidadeMinima)).map((i) => ({ organizacaoId, canal: c.canal, origem: i.origem, referenciaId: i.referenciaId, categoria: i.categoria, severidade: i.severidade })),
  );
  if (data.length === 0) return 0;
  const r = await tx.alertaSaida.createMany({ data, skipDuplicates: true });
  return r.count;
}
