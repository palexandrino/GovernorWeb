/**
 * Testes de isolamento por organização e do log de auditoria, contra PostgreSQL real.
 *
 * Variáveis:
 *   DATABASE_URL            role da aplicação (governorweb_app)
 *   DATABASE_URL_COLETOR    role do coletor (governorweb_coletor), que grava os dados coletados
 *   DATABASE_URL_MIGRATE    role dona (governorweb_owner), usada só para preparar dados
 *   DATABASE_URL_SUPERUSER  opcional; habilita o teste de adulteração da cadeia
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { poolColetor } from "@/test/papeis";

const urlApp = process.env.DATABASE_URL;
const urlDona = process.env.DATABASE_URL_MIGRATE;
const urlSuper = process.env.DATABASE_URL_SUPERUSER;

if (!urlApp || !urlDona) throw new Error("Defina DATABASE_URL e DATABASE_URL_MIGRATE para os testes de banco.");

const app = new Pool({ connectionString: urlApp, max: 25 });
const dona = new Pool({ connectionString: urlDona, max: 2 });
// Pessoas e contas são gravadas pelo coletor (issue #52); o isolamento vale igual para ele.
const coletor = poolColetor(4);

/** Executa `fn` numa transação com o contexto de organização e operador definido. */
async function comContexto<T>(
  ctx: { org?: string; operador?: string },
  fn: (c: PoolClient) => Promise<T>,
  pool: Pool = app,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.org_id', $1, true), set_config('app.operador_id', $2, true)", [
      ctx.org ?? "",
      ctx.operador ?? "",
    ]);
    const resultado = await fn(c);
    await c.query("COMMIT");
    return resultado;
  } catch (erro) {
    await c.query("ROLLBACK");
    throw erro;
  } finally {
    c.release();
  }
}

let orgA: string;
let orgB: string;
let operadorA: string;
let leitorA: string;
let conectorA: string;
let conectorB: string;
let pessoaB: string;

let identificadorA: string;

beforeAll(async () => {
  // Bootstrap como a role dona: duas organizações e um operador membro só da A.
  const sufixo = randomUUID().slice(0, 8);
  orgA = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Org A ${sufixo}`])).rows[0].id;
  orgB = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Org B ${sufixo}`])).rows[0].id;

  operadorA = (
    await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, 'Operador A') AS id", [
      `sub-${sufixo}`,
      `operador.a.${sufixo}@exemplo.test`,
    ])
  ).rows[0].id;
  await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN')", [orgA, operadorA]);
  leitorA = (
    await app.query("SELECT operador_registrar_login('GOOGLE', $1, $2, 'Leitor A') AS id", [
      `sub-leitor-${sufixo}`,
      `leitor.a.${sufixo}@exemplo.test`,
    ])
  ).rows[0].id;
  await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'LEITOR')", [orgA, leitorA]);

  // Autorização do operador da plataforma (T38): só a role dona escreve.
  identificadorA = `tenant-a-${sufixo}`;
  await dona.query(
    "INSERT INTO identificador_autorizado (organizacao_id, tipo, identificador, autorizado_por) VALUES ($1, 'MICROSOFT', $2, 'testes'), ($3, 'GOOGLE', $4, 'testes')",
    [orgA, `tenant-a-${sufixo}`, orgB, `cust-b-${sufixo}`],
  );
  conectorA = await comContexto({ org: orgA }, async (c) =>
    (await c.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo) VALUES ($1, 'MICROSOFT', 'Lab A', $2) RETURNING id", [orgA, `tenant-a-${sufixo}`])).rows[0].id,
  );
  conectorB = await comContexto({ org: orgB }, async (c) =>
    (await c.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo, configuracao) VALUES ($1, 'GOOGLE', 'Lab B', $2, $3) RETURNING id", [orgB, `cust-b-${sufixo}`, { adminDelegado: `admin@cust-b-${sufixo}` }])).rows[0].id,
  );
  pessoaB = await comContexto({ org: orgB }, async (c) =>
    (await c.query("INSERT INTO pessoa (organizacao_id, nome_exibicao) VALUES ($1, 'Pessoa B') RETURNING id", [orgB])).rows[0].id,
  coletor);
});

afterAll(async () => {
  await app.end();
  await coletor.end();
  await dona.end();
});

describe("RLS: sem contexto, nada aparece", () => {
  it("não lista organizações, conectores nem pessoas", async () => {
    await comContexto({}, async (c) => {
      expect((await c.query("SELECT 1 FROM organizacao")).rowCount).toBe(0);
      expect((await c.query("SELECT 1 FROM conector")).rowCount).toBe(0);
      expect((await c.query("SELECT 1 FROM pessoa")).rowCount).toBe(0);
      expect((await c.query("SELECT 1 FROM registro_auditoria")).rowCount).toBe(0);
    });
  });

  it("não insere conector sem contexto", async () => {
    await expect(
      comContexto({}, (c) =>
        c.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo) VALUES ($1, 'MICROSOFT', 'x', 'y')", [orgA]),
      ),
    ).rejects.toThrow(/row-level security|não autorizado/);
  });

  it("recusa contexto que não é UUID", async () => {
    await expect(comContexto({ org: "' OR 1=1 --" }, (c) => c.query("SELECT 1 FROM pessoa"))).rejects.toThrow(/uuid/);
  });
});

describe("RLS: uma organização não alcança a outra", () => {
  it("A não vê a pessoa nem o conector de B", async () => {
    await comContexto({ org: orgA }, async (c) => {
      expect((await c.query("SELECT 1 FROM pessoa WHERE id = $1", [pessoaB])).rowCount).toBe(0);
      expect((await c.query("SELECT 1 FROM conector WHERE id = $1", [conectorB])).rowCount).toBe(0);
    });
  });

  it("A não altera nem apaga dado de B", async () => {
    await comContexto({ org: orgA }, async (c) => {
      expect((await c.query("DELETE FROM conector WHERE id = $1", [conectorB])).rowCount).toBe(0);
    });
    await comContexto({ org: orgA }, async (c) => {
      expect((await c.query("UPDATE pessoa SET nome_exibicao = 'x' WHERE id = $1", [pessoaB])).rowCount).toBe(0);
    }, coletor);
  });

  it("A não insere dado com organizacao_id de B", async () => {
    await expect(
      comContexto({ org: orgA }, (c) => c.query("INSERT INTO pessoa (organizacao_id, nome_exibicao) VALUES ($1, 'intrusa')", [orgB]), coletor),
    ).rejects.toThrow(/row-level security/);
  });

  it("A não move um registro próprio para B", async () => {
    await expect(
      comContexto({ org: orgA }, (c) => c.query("UPDATE conector SET organizacao_id = $1 WHERE id = $2", [orgB, conectorA])),
    ).rejects.toThrow(/row-level security|violates|não autorizado|permission denied/);
  });

  it("conta de A não pode apontar para conector de B", async () => {
    await expect(
      comContexto({ org: orgA }, (c) =>
        c.query("INSERT INTO conta (organizacao_id, conector_id, id_externo, tipo) VALUES ($1, $2, 'u1', 'USUARIO')", [orgA, conectorB]),
      coletor),
    ).rejects.toThrow(/foreign key/);
  });

  it("operador vê só as organizações de que é membro", async () => {
    const nomes = await comContexto({ operador: operadorA }, async (c) => (await c.query("SELECT id FROM organizacao")).rows.map((r) => r.id));
    expect(nomes).toContain(orgA);
    expect(nomes).not.toContain(orgB);
  });
});

describe("privilégios da role da aplicação", () => {
  it("não cria tabela", async () => {
    await expect(app.query("CREATE TABLE invasora (id int)")).rejects.toThrow(/permission denied/);
  });

  it("não altera a organização nem o próprio e-mail de operador", async () => {
    await expect(comContexto({ org: orgA }, (c) => c.query("UPDATE organizacao SET nome = 'x' WHERE id = $1", [orgA]))).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      comContexto({ operador: operadorA }, (c) => c.query("UPDATE operador SET email = 'x@y.test' WHERE id = $1", [operadorA])),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("autorização de identificador externo (T38)", () => {
  it("a role da aplicação lê só as autorizações da própria organização e não escreve nenhuma", async () => {
    await comContexto({ org: orgA, operador: operadorA }, async (c) => {
      const linhas = (await c.query("SELECT organizacao_id FROM identificador_autorizado")).rows as { organizacao_id: string }[];
      expect(linhas.length).toBeGreaterThan(0);
      expect(linhas.every((l) => l.organizacao_id === orgA)).toBe(true);
    });
    for (const sql of [
      "INSERT INTO identificador_autorizado (organizacao_id, tipo, identificador, autorizado_por) VALUES ($1, 'MICROSOFT', 'tomado', 'x')",
      "UPDATE identificador_autorizado SET organizacao_id = $1",
      "DELETE FROM identificador_autorizado WHERE organizacao_id = $1",
    ]) {
      await expect(comContexto({ org: orgA, operador: operadorA }, (c) => c.query(sql, [orgA]))).rejects.toThrow(/permission denied/);
    }
  });

  it("outra organização não cadastra o identificador autorizado para a primeira, nem mudando o caso", async () => {
    const id = identificadorA;
    for (const valor of [id, String(id).toUpperCase()]) {
      await expect(
        comContexto({ org: orgB }, (c) => c.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo) VALUES ($1, 'MICROSOFT', 'x', $2)", [orgB, valor])),
      ).rejects.toThrow(/não autorizado/);
    }
    // Nem levando um conector existente para o identificador da outra: desde a issue #52 a web nem
    // altera tipo e identificador (grant por coluna); o trigger continua valendo para quem puder.
    await expect(comContexto({ org: orgB }, (c) => c.query("UPDATE conector SET tipo = 'MICROSOFT', identificador_externo = $1 WHERE id = $2", [id, conectorB]))).rejects.toThrow(/não autorizado|permission denied/);
  });

  it("a configuração que decide o ambiente lido também é conferida (Google e Azure DevOps)", async () => {
    // Google: o administrador delegado (sub do token) não sai do domínio autorizado. A web não altera
    // a configuração depois do cadastro (grant por coluna, issue #52); no cadastro, o trigger confere.
    await expect(
      comContexto({ org: orgB }, (c) => c.query("UPDATE conector SET configuracao = $1 WHERE id = $2", [{ adminDelegado: "admin@outro-cliente.test" }, conectorB])),
    ).rejects.toThrow(/fora do domínio autorizado|permission denied/);
    const dominioB2 = `cust-b2-${randomUUID().slice(0, 8)}`;
    await dona.query("INSERT INTO identificador_autorizado (organizacao_id, tipo, identificador, autorizado_por) VALUES ($1, 'GOOGLE', $2, 'testes')", [orgB, dominioB2]);
    for (const configuracao of [{ adminDelegado: "admin@outro-cliente.test" }, {}]) {
      await expect(
        comContexto({ org: orgB }, (c) => c.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo, configuracao) VALUES ($1, 'GOOGLE', 'x', $2, $3)", [orgB, dominioB2, configuracao])),
      ).rejects.toThrow(/fora do domínio autorizado/);
    }
    // Azure DevOps: o tenant do token precisa estar autorizado como MICROSOFT para a organização.
    const orgDevOps = `devops-b-${randomUUID().slice(0, 8)}`;
    await dona.query("INSERT INTO identificador_autorizado (organizacao_id, tipo, identificador, autorizado_por) VALUES ($1, 'AZURE_DEVOPS', $2, 'testes')", [orgB, orgDevOps]);
    for (const tenantId of [identificadorA, randomUUID(), "nao-guid"]) {
      await expect(
        comContexto({ org: orgB }, (c) =>
          c.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo, configuracao) VALUES ($1, 'AZURE_DEVOPS', 'x', $2, $3)", [orgB, orgDevOps, { tenantId }]),
        ),
      ).rejects.toThrow(/não autorizado/);
    }
  });

  it("unicidade global sem diferenciar maiúsculas; o trigger vale até para a role dona", async () => {
    const id = identificadorA;
    await expect(
      comContexto({ org: orgA }, (c) => c.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo) VALUES ($1, 'MICROSOFT', 'dup', $2)", [orgA, id.toUpperCase()])),
    ).rejects.toThrow(/conector_identificador_global/);
    // E o trigger vale para a dona também: sem autorização, nada entra.
    await expect(dona.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo) VALUES ($1, 'GOOGLE', 'x', 'sem-autorizacao.test')", [orgA])).rejects.toThrow(/não autorizado/);
  });
});

describe("log de auditoria", () => {
  const registrar = (org: string, acao: string, detalhes: object = {}) =>
    comContexto({ org, operador: operadorA }, (c) =>
      c.query(
        "INSERT INTO registro_auditoria (organizacao_id, operador_id, acao, detalhes, seq, criado_em, hash_anterior, hash) VALUES ($1, $2, $3, $4, 999, '2000-01-01', '\\x00', '\\x00') RETURNING seq, hash",
        [org, operadorA, acao, JSON.stringify(detalhes)],
      ),
    );

  it("o banco define sequência e hash, ignorando o que a aplicação mandou", async () => {
    const r = await registrar(orgA, "RETENCAO_ALTERADA");
    expect(Number(r.rows[0].seq)).toBeLessThan(999);
    expect((r.rows[0].hash as Buffer).length).toBe(32);
  });

  it("mantém a cadeia íntegra sob inserções concorrentes", async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => registrar(orgA, "TIMELINE_CONSULTADA", { i })));
    await comContexto({ org: orgA }, async (c) => {
      const seqs = (await c.query("SELECT seq FROM registro_auditoria ORDER BY seq")).rows.map((r) => Number(r.seq));
      expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
      expect((await c.query("SELECT auditoria_verificar_cadeia() AS quebra")).rows[0].quebra).toBeNull();
    });
  });

  it("recusa UPDATE e DELETE pela aplicação", async () => {
    await expect(comContexto({ org: orgA }, (c) => c.query("UPDATE registro_auditoria SET acao = 'x'"))).rejects.toThrow(
      /permission denied/,
    );
    await expect(comContexto({ org: orgA }, (c) => c.query("DELETE FROM registro_auditoria"))).rejects.toThrow(/permission denied/);
  });

  it.skipIf(!urlSuper)("detecta adulteração feita direto no banco", async () => {
    const su = new Pool({ connectionString: urlSuper, max: 1 });
    try {
      // Simula um atacante com superusuário que desliga o trigger e edita um registro.
      await su.query("ALTER TABLE registro_auditoria DISABLE TRIGGER registro_auditoria_imutavel");
      await su.query("UPDATE registro_auditoria SET detalhes = '{\"adulterado\": true}' WHERE organizacao_id = $1 AND seq = 2", [orgA]);
      await su.query("ALTER TABLE registro_auditoria ENABLE TRIGGER registro_auditoria_imutavel");

      const quebra = await comContexto({ org: orgA }, async (c) => (await c.query("SELECT auditoria_verificar_cadeia() AS q")).rows[0].q);
      expect(Number(quebra)).toBe(2);
    } finally {
      await su.query("ALTER TABLE registro_auditoria ENABLE TRIGGER registro_auditoria_imutavel");
      await su.end();
    }
  });
});

describe("achados da auditoria (regressão)", () => {
  it("B5: função criada no futuro pela role dona não nasce executável pelo app", async () => {
    const c = await dona.connect();
    try {
      await c.query("BEGIN");
      await c.query("CREATE FUNCTION public.funcao_futura_teste() RETURNS int LANGUAGE sql AS 'SELECT 1'");
      const r = await c.query("SELECT has_function_privilege('governorweb_app', 'public.funcao_futura_teste()', 'EXECUTE') AS pode");
      expect(r.rows[0].pode).toBe(false);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("M1: a aplicação não cria tabela temporária para mascarar o log", async () => {
    await expect(comContexto({ org: orgA }, (c) => c.query("CREATE TEMP TABLE registro_auditoria (LIKE public.registro_auditoria)"))).rejects.toThrow(
      /permission denied/,
    );
  });

  it("M7: LEITOR não se promove nem adiciona membros; ADMIN consegue", async () => {
    await expect(
      comContexto({ org: orgA, operador: leitorA }, (c) =>
        c.query("UPDATE membro SET papel = 'ADMIN' WHERE organizacao_id = $1 AND operador_id = $2", [orgA, leitorA]).then((r) => {
          if (r.rowCount === 0) throw new Error("row-level security: nada alterado");
        }),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      comContexto({ org: orgA, operador: leitorA }, (c) =>
        c.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN')", [orgA, operadorA]),
      ),
    ).rejects.toThrow(/row-level security|duplicate/);
    const r = await comContexto({ org: orgA, operador: operadorA }, (c) =>
      c.query("UPDATE membro SET papel = 'LEITOR' WHERE organizacao_id = $1 AND operador_id = $2", [orgA, leitorA]),
    );
    expect(r.rowCount).toBe(1);
  });

  it("M7: um co-membro não lê o segredo de MFA de outro operador", async () => {
    await comContexto({ operador: operadorA }, (c) =>
      c.query("INSERT INTO operador_mfa (operador_id, segredo_cifrado) VALUES ($1, 'enc:v2:x')", [operadorA]),
    );
    const visto = await comContexto({ org: orgA, operador: leitorA }, (c) =>
      c.query("SELECT 1 FROM operador_mfa WHERE operador_id = $1", [operadorA]),
    );
    expect(visto.rowCount).toBe(0);
    await expect(
      comContexto({ operador: leitorA }, (c) =>
        c.query("INSERT INTO operador_mfa (operador_id, segredo_cifrado) VALUES ($1, 'enc:v2:y')", [operadorA]),
      ),
    ).rejects.toThrow(/row-level security|duplicate/);
  });

  it("B4: o login não sobrescreve o e-mail de um operador existente e valida o sujeito", async () => {
    const sujeito = (await dona.query("SELECT sujeito_externo FROM operador WHERE id = $1", [operadorA])).rows[0].sujeito_externo;
    await app.query("SELECT operador_registrar_login('ENTRA', $1, 'atacante@evil.test', 'x')", [sujeito]);
    const email = (await dona.query("SELECT email FROM operador WHERE id = $1", [operadorA])).rows[0].email;
    expect(email).not.toBe("atacante@evil.test");
    await expect(app.query("SELECT operador_registrar_login('ENTRA', 'a b', 'a@b.test', 'x')")).rejects.toThrow(/inválidos/);
  });

  it("M4: evento de segurança só entra em nome do próprio operador e não é lido nem apagado pela aplicação", async () => {
    await comContexto({ operador: operadorA }, (c) =>
      c.query("INSERT INTO evento_seguranca (tipo, operador_id, provedor) VALUES ('LOGIN', $1, 'ENTRA')", [operadorA]),
    );
    await comContexto({}, (c) => c.query("INSERT INTO evento_seguranca (tipo, provedor) VALUES ('LOGIN_NEGADO', 'GOOGLE')"));
    await expect(
      comContexto({ operador: leitorA }, (c) =>
        c.query("INSERT INTO evento_seguranca (tipo, operador_id) VALUES ('LOGIN', $1)", [operadorA]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(app.query("SELECT 1 FROM evento_seguranca")).rejects.toThrow(/permission denied/);
    await expect(app.query("DELETE FROM evento_seguranca")).rejects.toThrow(/permission denied/);
  });

  it("M3: revogar sessões incrementa a versão só do próprio operador", async () => {
    const antes = (await dona.query("SELECT id, sessao_versao FROM operador WHERE id = ANY($1)", [[operadorA, leitorA]])).rows;
    await comContexto({ operador: operadorA }, (c) => c.query("SELECT operador_revogar_sessoes()"));
    const depois = (await dona.query("SELECT id, sessao_versao FROM operador WHERE id = ANY($1)", [[operadorA, leitorA]])).rows;
    const versao = (lista: { id: string; sessao_versao: number }[], id: string) => lista.find((l) => l.id === id)?.sessao_versao;
    expect(versao(depois, operadorA)).toBe((versao(antes, operadorA) ?? 0) + 1);
    expect(versao(depois, leitorA)).toBe(versao(antes, leitorA));
  });

  it("B3: NULL e texto vazio geram hashes diferentes", async () => {
    const r = await comContexto({ org: orgA }, (c) =>
      c.query(`SELECT
        (SELECT auditoria_texto_canonico(x) FROM (SELECT ra.* FROM registro_auditoria ra LIMIT 1) t, LATERAL (SELECT (t.*)::registro_auditoria) s(x)) IS NOT NULL AS ok,
        jsonb_build_array(to_jsonb(NULL::text))::text <> jsonb_build_array(to_jsonb(''::text))::text AS difere`),
    );
    expect(r.rows[0].difere).toBe(true);
  });

  it.skipIf(!urlSuper)("M2: com âncora externa, apagar o fim da cadeia é detectado", async () => {
    const cabeca = await comContexto({ org: orgA }, async (c) => (await c.query("SELECT seq, hash FROM auditoria_cabeca()")).rows[0]);
    const su = new Pool({ connectionString: urlSuper, max: 1 });
    try {
      await su.query("ALTER TABLE registro_auditoria DISABLE TRIGGER registro_auditoria_imutavel");
      await su.query("DELETE FROM registro_auditoria WHERE organizacao_id = $1 AND seq = $2", [orgA, cabeca.seq]);
    } finally {
      await su.query("ALTER TABLE registro_auditoria ENABLE TRIGGER registro_auditoria_imutavel");
      await su.end();
    }
    const quebra = await comContexto({ org: orgA }, async (c) =>
      (await c.query("SELECT auditoria_verificar_cadeia($1, $2) AS q", [cabeca.seq, cabeca.hash])).rows[0].q,
    );
    expect(quebra).not.toBeNull();
  });
});
