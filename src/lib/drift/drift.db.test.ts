/**
 * Drift e fila de alertas contra PostgreSQL real: quem lê e quem grava cada tabela (três roles),
 * isolamento entre organizações e retenção.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { poolColetor } from "@/test/papeis";

const urlApp = process.env.DATABASE_URL;
const urlDona = process.env.DATABASE_URL_MIGRATE;
if (!urlApp || !urlDona) throw new Error("Defina DATABASE_URL e DATABASE_URL_MIGRATE para os testes de banco.");
const app = new Pool({ connectionString: urlApp, max: 2 });
const dona = new Pool({ connectionString: urlDona, max: 2 });
const coletor = poolColetor(2);

let org: string;
let orgB: string;
let leitor: string;
let conector: string;
const mudancaId = randomUUID();

async function operador(nome: string): Promise<string> {
  return (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, $3) AS id", [randomUUID(), `${randomUUID().slice(0, 6)}@exemplo.test`, nome])).rows[0].id;
}

async function na<T>(pool: Pool, organizacao: string, operadorId: string | null, sql: string, valores: unknown[] = []): Promise<T[]> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.org_id', $1, true)", [organizacao]);
    if (operadorId) await c.query("SELECT set_config('app.operador_id', $1, true)", [operadorId]);
    const r = await c.query(sql, valores);
    await c.query("COMMIT");
    return r.rows as T[];
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  const sufixo = randomUUID().slice(0, 8);
  org = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Drift ${sufixo}`])).rows[0].id;
  orgB = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Outra ${sufixo}`])).rows[0].id;
  leitor = await operador("Leitor sem timeline");
  await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel, acesso_timeline) VALUES ($1, $2, 'LEITOR', false)", [org, leitor]);
  // Conector direto pela dona (a autorização de tenant não é o assunto aqui).
  const c = await dona.connect();
  try {
    await c.query("BEGIN");
    await c.query("ALTER TABLE conector NO FORCE ROW LEVEL SECURITY");
    await c.query("ALTER TABLE conector DISABLE TRIGGER USER");
    conector = (await c.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo) VALUES ($1, 'GOOGLE', 'Demo', $2) RETURNING id", [org, `${sufixo}.example`])).rows[0].id;
    await c.query("ALTER TABLE conector ENABLE TRIGGER USER");
    await c.query("ALTER TABLE conector FORCE ROW LEVEL SECURITY");
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
  await na(coletor, org, null, "INSERT INTO mudanca (id, organizacao_id, conector_id, tipo, severidade, chave, titulo) VALUES ($1, $2, $3, 'MFA_REMOVIDO', 'ALTA', 'k1', 'MFA removido: x')", [mudancaId, org, conector]);
  await na(coletor, org, null, "INSERT INTO alerta_saida (organizacao_id, canal, origem, referencia_id, categoria, severidade) VALUES ($1, 'WEBHOOK', 'MUDANCA', $2, 'MFA_REMOVIDO', 'ALTA')", [org, mudancaId]);
});

afterAll(async () => {
  await Promise.all([app.end(), dona.end(), coletor.end()]);
});

describe("mudanças", () => {
  it("qualquer membro lê (postura), inclusive leitor sem timeline", async () => {
    expect(await na(app, org, leitor, "SELECT tipo FROM mudanca")).toEqual([{ tipo: "MFA_REMOVIDO" }]);
  });
  it("a web não grava, não altera e não apaga", async () => {
    await expect(na(app, org, leitor, "INSERT INTO mudanca (id, organizacao_id, conector_id, tipo, severidade, chave, titulo) VALUES ($1, $2, $3, 'CONTA_CRIADA', 'BAIXA', 'k2', 't')", [randomUUID(), org, conector])).rejects.toThrow(/permission denied/);
    await expect(na(app, org, leitor, "UPDATE mudanca SET severidade = 'BAIXA'")).rejects.toThrow(/permission denied/);
    await expect(na(app, org, leitor, "DELETE FROM mudanca")).rejects.toThrow(/permission denied/);
  });
  it("o coletor só insere: não lê, não altera, não apaga e não grava em outra organização", async () => {
    await expect(na(coletor, org, null, "SELECT id FROM mudanca")).rejects.toThrow(/permission denied/);
    await expect(na(coletor, org, null, "UPDATE mudanca SET titulo = 'x'")).rejects.toThrow(/permission denied/);
    await expect(na(coletor, org, null, "DELETE FROM mudanca")).rejects.toThrow(/permission denied/);
    await expect(na(coletor, org, null, "INSERT INTO mudanca (id, organizacao_id, conector_id, tipo, severidade, chave, titulo, detectada_em) VALUES ($1, $2, $3, 'CONTA_CRIADA', 'BAIXA', 'k3', 't', now() - interval '1 year')", [randomUUID(), org, conector])).rejects.toThrow(/permission denied/);
    await expect(na(coletor, org, null, "INSERT INTO mudanca (id, organizacao_id, conector_id, tipo, severidade, chave, titulo) VALUES ($1, $2, $3, 'CONTA_CRIADA', 'BAIXA', 'k4', 't')", [randomUUID(), orgB, conector])).rejects.toThrow();
    await expect(na(coletor, org, null, "INSERT INTO mudanca (id, organizacao_id, conector_id, tipo, severidade, chave, titulo) VALUES ($1, $2, $3, 'INVENTADO', 'BAIXA', 'k5', 't')", [randomUUID(), org, conector])).rejects.toThrow(/check/);
  });
});

describe("fila de alertas", () => {
  it("a web só lê o estado da entrega", async () => {
    expect(await na(app, org, leitor, "SELECT categoria, estado FROM alerta_saida")).toEqual([{ categoria: "MFA_REMOVIDO", estado: "PENDENTE" }]);
    await expect(na(app, org, leitor, "UPDATE alerta_saida SET estado = 'ENVIADO'")).rejects.toThrow(/permission denied/);
    await expect(na(app, org, leitor, "INSERT INTO alerta_saida (organizacao_id, canal, origem, referencia_id, categoria, severidade) VALUES ($1, 'WEBHOOK', 'MUDANCA', $2, 'MFA_REMOVIDO', 'ALTA')", [org, randomUUID()])).rejects.toThrow(/permission denied/);
    await expect(na(app, org, leitor, "DELETE FROM alerta_saida")).rejects.toThrow(/permission denied/);
  });
  it("o coletor atualiza só as colunas da entrega e não apaga", async () => {
    expect(await na(coletor, org, null, "UPDATE alerta_saida SET estado = 'ENVIADO', tentativas = 1, enviado_em = now() RETURNING estado")).toEqual([{ estado: "ENVIADO" }]);
    await expect(na(coletor, org, null, "UPDATE alerta_saida SET categoria = 'OUTRA_COISA'")).rejects.toThrow(/permission denied/);
    await expect(na(coletor, org, null, "UPDATE alerta_saida SET organizacao_id = $1", [orgB])).rejects.toThrow(/permission denied/);
    await expect(na(coletor, org, null, "DELETE FROM alerta_saida")).rejects.toThrow(/permission denied/);
    await expect(na(coletor, org, null, "INSERT INTO alerta_saida (organizacao_id, canal, origem, referencia_id, categoria, severidade, estado) VALUES ($1, 'WEBHOOK', 'MUDANCA', $2, 'MFA_REMOVIDO', 'ALTA', 'ENVIADO')", [org, randomUUID()])).rejects.toThrow(/permission denied/);
    await expect(na(coletor, org, null, "INSERT INTO alerta_saida (organizacao_id, canal, origem, referencia_id, categoria, severidade) VALUES ($1, 'WEBHOOK', 'MUDANCA', $2, 'texto livre com nome', 'ALTA')", [org, randomUUID()])).rejects.toThrow(/check/);
  });
  it("um alerta por canal: o mesmo registro entra uma vez em cada canal, e canal desconhecido é recusado", async () => {
    const ins = (canal: string) => na<{ n: number }>(coletor, org, null, "WITH i AS (INSERT INTO alerta_saida (organizacao_id, canal, origem, referencia_id, categoria, severidade) VALUES ($1, $3, 'MUDANCA', $2, 'MFA_REMOVIDO', 'ALTA') ON CONFLICT DO NOTHING RETURNING 1) SELECT count(*)::int AS n FROM i", [org, mudancaId, canal]);
    expect((await ins("SENTINEL"))[0]?.n).toBe(1);
    expect((await ins("SENTINEL"))[0]?.n).toBe(0);
    await expect(ins("FTP")).rejects.toThrow(/check/);
    await expect(na(coletor, org, null, "INSERT INTO alerta_saida (organizacao_id, origem, referencia_id, categoria, severidade) VALUES ($1, 'MUDANCA', $2, 'MFA_REMOVIDO', 'ALTA')", [org, randomUUID()])).rejects.toThrow(/null value|not-null/);
    await expect(na(coletor, org, null, "UPDATE alerta_saida SET canal = 'JIRA'")).rejects.toThrow(/permission denied/);
    await na(coletor, org, null, "UPDATE alerta_saida SET estado = 'ENVIADO' WHERE canal = 'SENTINEL'");
  });
  it("não duplica o alerta do mesmo registro", async () => {
    const r = await na<{ n: number }>(coletor, org, null, "WITH i AS (INSERT INTO alerta_saida (organizacao_id, canal, origem, referencia_id, categoria, severidade) VALUES ($1, 'WEBHOOK', 'MUDANCA', $2, 'MFA_REMOVIDO', 'ALTA') ON CONFLICT DO NOTHING RETURNING 1) SELECT count(*)::int AS n FROM i", [org, mudancaId]);
    expect(r[0]?.n).toBe(0);
  });
});

describe("entrega fora da coleta", () => {
  it("só o coletor lista as organizações com alerta pendente vencido, e só os ids", async () => {
    const pendente = randomUUID();
    await na(coletor, org, null, "INSERT INTO alerta_saida (organizacao_id, canal, origem, referencia_id, categoria, severidade) VALUES ($1, 'WEBHOOK', 'MUDANCA', $2, 'CONTA_REATIVADA', 'MEDIA')", [org, pendente]);
    const ids = (await coletor.query("SELECT organizacao_id FROM alerta_organizacoes_pendentes(ARRAY['WEBHOOK']) AS organizacao_id")).rows.map((r) => r.organizacao_id);
    expect(ids).toContain(org);
    expect(ids).not.toContain(orgB);
    // Canal que este coletor não entrega (desligado na configuração) não acorda a entrega.
    const soJira = (await coletor.query("SELECT organizacao_id FROM alerta_organizacoes_pendentes(ARRAY['JIRA']) AS organizacao_id")).rows.map((r) => r.organizacao_id);
    expect(soJira).not.toContain(org);
    await expect(app.query("SELECT alerta_organizacoes_pendentes(ARRAY['WEBHOOK'])")).rejects.toThrow(/permission denied/);
    // O contexto da sessão volta ao que era (nenhum).
    const c = await coletor.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT * FROM alerta_organizacoes_pendentes(ARRAY['WEBHOOK'])");
      expect((await c.query("SELECT coalesce(current_setting('app.org_id', true), '') AS o")).rows[0].o).toBe("");
      await c.query("ROLLBACK");
    } finally {
      c.release();
    }
  });
  it("a reivindicação com SKIP LOCKED não entrega o mesmo alerta a dois coletores", async () => {
    const reivindicar = `WITH e AS (SELECT id FROM alerta_saida WHERE estado = 'PENDENTE' AND proxima_tentativa_em <= now() ORDER BY criado_em LIMIT 20 FOR UPDATE SKIP LOCKED)
      UPDATE alerta_saida s SET proxima_tentativa_em = now() + interval '10 minutes' FROM e WHERE s.id = e.id RETURNING s.id`;
    const a = await coletor.connect();
    try {
      await a.query("BEGIN");
      await a.query("SELECT set_config('app.org_id', $1, true)", [org]);
      const primeiro = (await a.query(reivindicar)).rows;
      expect(primeiro.length).toBeGreaterThan(0);
      // Segundo coletor, ao mesmo tempo: não vê as linhas travadas.
      const segundo = await na<{ id: string }>(coletor, org, null, reivindicar);
      expect(segundo.filter((x) => primeiro.some((p) => p.id === x.id))).toEqual([]);
      await a.query("COMMIT");
    } finally {
      a.release();
    }
    // Depois do commit, a reserva vale: ninguém pega de novo antes de vencer.
    expect(await na(coletor, org, null, reivindicar)).toEqual([]);
  });
});

describe("isolamento e retenção", () => {
  it("outra organização não vê mudanças nem alertas", async () => {
    expect(await na(app, orgB, null, "SELECT id FROM mudanca")).toHaveLength(0);
    expect(await na(app, orgB, null, "SELECT id FROM alerta_saida")).toHaveLength(0);
    expect(await na(coletor, orgB, null, "SELECT id FROM alerta_saida")).toHaveLength(0);
  });
  it("a retenção apaga mudanças antigas (prazo da timeline) e alertas com mais de 90 dias", async () => {
    await dona.query("UPDATE organizacao SET retencao_eventos_dias = 30 WHERE id = $1", [org]);
    const c = await dona.connect();
    try {
      await c.query("BEGIN");
      await c.query("ALTER TABLE mudanca NO FORCE ROW LEVEL SECURITY");
      await c.query("ALTER TABLE alerta_saida NO FORCE ROW LEVEL SECURITY");
      await c.query("UPDATE mudanca SET detectada_em = now() - interval '40 days' WHERE organizacao_id = $1", [org]);
      await c.query("UPDATE alerta_saida SET criado_em = now() - interval '100 days' WHERE organizacao_id = $1", [org]);
      await c.query("ALTER TABLE mudanca FORCE ROW LEVEL SECURITY");
      await c.query("ALTER TABLE alerta_saida FORCE ROW LEVEL SECURITY");
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
    await coletor.query("SELECT evento_aplicar_retencao_todas()");
    expect(await na(app, org, leitor, "SELECT id FROM mudanca")).toHaveLength(0);
    expect(await na(app, org, leitor, "SELECT id FROM alerta_saida")).toHaveLength(0);
  });
});
