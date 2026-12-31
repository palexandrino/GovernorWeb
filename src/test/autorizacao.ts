/**
 * Autoriza um identificador externo para uma organização, como faz `npm run autorizar` (T38, #42).
 * Só a role dona escreve nessa tabela; nos testes, passe o pool ou client da `DATABASE_URL_MIGRATE`.
 */
type Consulta = { query: (sql: string, valores: unknown[]) => Promise<{ rows: unknown[] }> };

export async function autorizarIdentificador(dona: Consulta, organizacaoId: string, tipo: string, identificador: string) {
  const r = await dona.query(
    `INSERT INTO identificador_autorizado (organizacao_id, tipo, identificador, autorizado_por, motivo)
     VALUES ($1, $2, lower($3), 'testes', 'fixture')
     ON CONFLICT (tipo, identificador) DO UPDATE SET identificador = EXCLUDED.identificador
     RETURNING organizacao_id`,
    [organizacaoId, tipo, identificador],
  );
  const dona_ = (r.rows[0] as { organizacao_id: string } | undefined)?.organizacao_id;
  if (dona_ !== organizacaoId) {
    throw new Error(`${tipo}:${identificador} já está autorizado para outra organização (banco reaproveitado? recrie o banco de teste).`);
  }
}
