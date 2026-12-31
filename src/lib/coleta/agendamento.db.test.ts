/**
 * Coleta agendada contra PostgreSQL real: a função do banco cria as coletas vencidas, sem
 * duplicar, respeitando o intervalo e só enquanto quem agendou for ADMIN.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { autorizarIdentificador } from "@/test/autorizacao";
import { comoColetor, poolColetor } from "@/test/papeis";

vi.mock("server-only", () => ({}));
const { executarColeta } = await import("@/lib/coleta/executar");

const urlApp = process.env.DATABASE_URL;
const urlDona = process.env.DATABASE_URL_MIGRATE;
if (!urlApp || !urlDona) throw new Error("Defina DATABASE_URL e DATABASE_URL_MIGRATE para os testes de banco.");
const app = new Pool({ connectionString: urlApp, max: 2 });
const dona = new Pool({ connectionString: urlDona, max: 2 });
// Agendamento, execução e retenção são do processo coletor (role governorweb_coletor, issue #52).
const coletor = poolColetor(2);

let org: string;
let admin: string;
let outroAdmin: string;
let agendado: string;
let manual: string;

const agendar = async () => (await coletor.query("SELECT coleta_agendar_vencidas() AS n")).rows[0].n as number;
const coletasDe = async (conector: string) =>
  (await dona.query("SELECT origem, solicitada_por, estado FROM coleta WHERE conector_id = $1 ORDER BY criada_em", [conector])).rows as { origem: string; solicitada_por: string; estado: string }[];

async function conector(tipo: "MICROSOFT", nome: string, horas: number | null) {
  const tenant = randomUUID();
  await autorizarIdentificador(dona, org, tipo, tenant);
  const c = await app.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.org_id', $1, true)", [org]);
    await c.query("SELECT set_config('app.operador_id', $1, true)", [admin]);
    const id = (await c.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo) VALUES ($1, $2, $3, $4) RETURNING id", [org, tipo, nome, tenant])).rows[0].id as string;
    if (horas !== null) await c.query("UPDATE conector SET agendamento_horas = $1, agendado_por = $2, agendado_em = now() WHERE id = $3", [horas, admin, id]);
    await c.query("COMMIT");
    return id;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  org = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Agenda ${randomUUID().slice(0, 6)}`])).rows[0].id;
  admin = (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, 'Admin agenda') AS id", [randomUUID(), `${randomUUID().slice(0, 6)}@exemplo.test`])).rows[0].id;
  outroAdmin = (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, 'Outro admin') AS id", [randomUUID(), `${randomUUID().slice(0, 6)}@exemplo.test`])).rows[0].id;
  await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN'), ($1, $3, 'ADMIN')", [org, admin, outroAdmin]);
  agendado = await conector("MICROSOFT", "Agendado", 1);
  manual = await conector("MICROSOFT", "Manual", null);
});

afterAll(async () => {
  await app.end();
  await coletor.end();
  await dona.end();
});

describe("coleta_agendar_vencidas", () => {
  it("cria a coleta vencida em nome de quem agendou, sem duplicar, e não toca no conector manual", async () => {
    expect(await agendar()).toBeGreaterThanOrEqual(1);
    expect(await coletasDe(agendado)).toEqual([{ origem: "AGENDADA", solicitada_por: admin, estado: "PENDENTE" }]);
    // Já há uma na fila: não cria outra
    await agendar();
    expect(await coletasDe(agendado)).toHaveLength(1);
    expect(await coletasDe(manual)).toEqual([]);
  });

  it("respeita o intervalo (contando coletas que falharam) e cria de novo quando vence", async () => {
    await dona.query("UPDATE coleta SET estado = 'FALHOU', concluida_em = now() WHERE conector_id = $1", [agendado]);
    await agendar();
    expect(await coletasDe(agendado)).toHaveLength(1);
    await dona.query("UPDATE coleta SET criada_em = now() - interval '61 minutes' WHERE conector_id = $1", [agendado]);
    await agendar();
    expect((await coletasDe(agendado)).map((k) => k.estado)).toEqual(["FALHOU", "PENDENTE"]);
  });

  it("quem agendou deixou de ser ADMIN: agendamento suspenso", async () => {
    await dona.query("UPDATE coleta SET estado = 'CONCLUIDA', concluida_em = now(), criada_em = now() - interval '2 hours' WHERE conector_id = $1", [agendado]);
    await dona.query("UPDATE membro SET papel = 'LEITOR' WHERE organizacao_id = $1 AND operador_id = $2", [org, admin]);
    await agendar();
    expect((await coletasDe(agendado)).every((k) => k.estado !== "PENDENTE")).toBe(true);
    await dona.query("UPDATE membro SET papel = 'ADMIN' WHERE organizacao_id = $1 AND operador_id = $2", [org, admin]);
    await agendar();
    expect((await coletasDe(agendado)).filter((k) => k.estado === "PENDENTE")).toHaveLength(1);
  });

  it("ninguém agenda em nome de outro operador, nem a aplicação direto no banco", async () => {
    const c = await app.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.org_id', $1, true)", [org]);
      await c.query("SELECT set_config('app.operador_id', $1, true)", [outroAdmin]);
      await expect(c.query("UPDATE conector SET agendamento_horas = 6, agendado_por = $1, agendado_em = now() WHERE id = $2", [admin, manual])).rejects.toThrow(/próprio ADMIN/);
      await c.query("ROLLBACK");
      // Em nome próprio, sendo ADMIN, passa
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.org_id', $1, true)", [org]);
      await c.query("SELECT set_config('app.operador_id', $1, true)", [outroAdmin]);
      await c.query("UPDATE conector SET agendamento_horas = 6, agendado_por = $1, agendado_em = now() WHERE id = $2", [outroAdmin, manual]);
      await c.query("ROLLBACK");
      // O coletor atualizar o estado do conector agendado por outro não esbarra no agendamento alheio
      const k = await coletor.connect();
      try {
        await k.query("BEGIN");
        await k.query("SELECT set_config('app.org_id', $1, true), set_config('app.operador_id', $2, true)", [org, outroAdmin]);
        expect((await k.query("UPDATE conector SET ultimo_erro = NULL WHERE id = $1", [agendado])).rowCount).toBe(1);
        await k.query("ROLLBACK");
      } finally {
        k.release();
      }
    } finally {
      c.release();
    }
  });

  it("autorização revogada e coleta já na fila: o conector fica de fora (não ocupa vaga do lote)", async () => {
    const revogado = await conector("MICROSOFT", "Revogado", 1);
    // Revogação pelo operador da plataforma (o conector é agendado, então a dona enxerga a linha)
    const r = await dona.query(
      "DELETE FROM identificador_autorizado a USING conector c WHERE c.id = $1 AND a.organizacao_id = c.organizacao_id AND a.identificador = lower(c.identificador_externo)",
      [revogado],
    );
    expect(r.rowCount).toBe(1);
    await agendar();
    expect(await coletasDe(revogado)).toEqual([]);
  });

  it("coleta agendada já na fila não roda se o autor deixou de ser ADMIN antes da execução", async () => {
    const pendente = (await dona.query("SELECT id FROM coleta WHERE conector_id = $1 AND estado = 'PENDENTE'", [agendado])).rows[0].id as string;
    await dona.query("UPDATE coleta SET estado = 'EXECUTANDO', iniciada_em = now(), tentativas = 1 WHERE id = $1", [pendente]);
    await dona.query("UPDATE membro SET papel = 'LEITOR' WHERE organizacao_id = $1 AND operador_id = $2", [org, admin]);
    const chamadas: string[] = [];
    const resultado = await comoColetor(() => executarColeta(
      { coletaId: pendente, organizacaoId: org, conectorId: agendado, operadorId: admin, tentativa: 1 },
      { fetchImpl: (async (u: RequestInfo | URL) => { chamadas.push(String(u)); return new Response("{}", { status: 500 }); }) as typeof fetch, agora: () => new Date() },
    ));
    await dona.query("UPDATE membro SET papel = 'ADMIN' WHERE organizacao_id = $1 AND operador_id = $2", [org, admin]);
    expect(resultado).toBe("FALHOU");
    expect(chamadas).toEqual([]);
    const k = (await dona.query("SELECT estado, erro FROM coleta WHERE id = $1", [pendente])).rows[0];
    expect(k).toEqual({ estado: "FALHOU", erro: expect.stringMatching(/agendamento suspenso/) });
    // Nem o conector fica em erro, nem a trilha ganha registro em nome de quem já não é ADMIN
    expect((await dona.query("SELECT estado FROM conector WHERE id = $1", [agendado])).rows[0]?.estado).not.toBe("ERRO");
    expect((await dona.query("SELECT count(*)::int AS n FROM registro_auditoria WHERE organizacao_id = $1 AND alvo_id = $2 AND acao LIKE 'COLETA_%'", [org, agendado])).rows[0].n).toBe(0);
  });

  it("retenção do histórico: apaga só coletas encerradas há mais de 180 dias", async () => {
    await dona.query("INSERT INTO coleta (organizacao_id, conector_id, solicitada_por, estado, criada_em, concluida_em) VALUES ($1, $2, $3, 'CONCLUIDA', now() - interval '200 days', now() - interval '200 days')", [org, manual, admin]);
    const antes = (await coletasDe(manual)).length;
    await coletor.query("SELECT coleta_aplicar_retencao()");
    expect((await coletasDe(manual)).length).toBe(antes - 1);
    // A web não agenda nem aplica retenção (funções só do coletor).
    await expect(app.query("SELECT coleta_aplicar_retencao()")).rejects.toMatchObject({ code: "42501" });
    await expect(app.query("SELECT coleta_agendar_vencidas()")).rejects.toMatchObject({ code: "42501" });
  });

  it("o banco recusa intervalo fora da lista e agendamento sem autor", async () => {
    const c = await app.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.org_id', $1, true)", [org]);
      await c.query("SELECT set_config('app.operador_id', $1, true)", [admin]);
      await expect(c.query("UPDATE conector SET agendamento_horas = 2 WHERE id = $1", [agendado])).rejects.toThrow(/check constraint/);
      await c.query("ROLLBACK");
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.org_id', $1, true)", [org]);
      await c.query("SELECT set_config('app.operador_id', $1, true)", [admin]);
      await expect(c.query("UPDATE conector SET agendamento_horas = 24, agendado_por = NULL WHERE id = $1", [agendado])).rejects.toThrow(/conector_agendamento_coerente/);
      await c.query("ROLLBACK");
    } finally {
      c.release();
    }
  });

  it("a aplicação sem contexto não enxerga conectores de outras organizações pela policy nova", async () => {
    const r = await app.query("SELECT count(*)::int AS n FROM conector");
    expect(r.rows[0].n).toBe(0);
  });
});
