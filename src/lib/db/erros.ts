/** Erros do banco que a API traduz em respostas próprias. */

/**
 * O trigger `conector_exige_autorizacao` recusou o conector (SQLSTATE GW403): o identificador não
 * está autorizado para a organização (T38, #42). Pelo adapter do Prisma o código chega em
 * `meta.driverAdapterError.cause.originalCode`.
 */
export function ehRecusaDeAutorizacao(e: unknown): boolean {
  const causa = (e as { meta?: { driverAdapterError?: { cause?: { originalCode?: unknown; code?: unknown } } } })?.meta?.driverAdapterError?.cause;
  return causa?.originalCode === "GW403" || causa?.code === "GW403";
}
