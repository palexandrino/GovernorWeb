/**
 * Separação entre a role da web e a do coletor (issue #52), contra PostgreSQL real.
 *
 * A matriz de privilégios é conferida no catálogo (o que a migração concedeu) e com tentativas
 * reais nos casos que mais importam: a web não grava dado coletado nem chama as funções do
 * coletor, e o coletor não toca em membros, MFA, sessões, tokens nem na configuração do conector.
 *
 * Variáveis: DATABASE_URL (web), DATABASE_URL_COLETOR (coletor), DATABASE_URL_MIGRATE (dona).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool, type PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { autorizarIdentificador } from "@/test/autorizacao";
import { poolColetor } from "@/test/papeis";

vi.mock("server-only", () => ({}));
const { ACOES_AUDITORIA } = await import("@/lib/auditoria");

const urlApp = process.env.DATABASE_URL;
const urlDona = process.env.DATABASE_URL_MIGRATE;
if (!urlApp || !urlDona) throw new Error("Defina DATABASE_URL e DATABASE_URL_MIGRATE para os testes de banco.");
const app = new Pool({ connectionString: urlApp, max: 2 });
const coletor = poolColetor(2);
const dona = new Pool({ connectionString: urlDona, max: 2 });

const WEB = "governorweb_app";
const COLETOR = "governorweb_coletor";

let org: string;
let admin: string;
let conector: string;
let conta: string;

async function naOrganizacao<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.org_id', $1, true), set_config('app.operador_id', $2, true)", [org, admin]);
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

const tabela = async (role: string, nome: string, priv: string) =>
  (await dona.query<{ ok: boolean }>("SELECT has_table_privilege($1, $2, $3) AS ok", [role, `public.${nome}`, priv])).rows[0]?.ok === true;
const coluna = async (role: string, nome: string, col: string, priv: string) =>
  (await dona.query<{ ok: boolean }>("SELECT has_column_privilege($1, $2, $3, $4) AS ok", [role, `public.${nome}`, col, priv])).rows[0]?.ok === true;
const funcao = async (role: string, assinatura: string) =>
  (await dona.query<{ ok: boolean }>("SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok", [role, `public.${assinatura}`])).rows[0]?.ok === true;

beforeAll(async () => {
  const sufixo = randomUUID().slice(0, 8);
  org = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Papéis ${sufixo}`])).rows[0].id;
  admin = (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, 'Admin papéis') AS id", [randomUUID(), `${sufixo}@exemplo.test`])).rows[0].id;
  await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN')", [org, admin]);
  const tenant = randomUUID();
  await autorizarIdentificador(dona, org, "MICROSOFT", tenant);
  conector = await naOrganizacao(app, async (c) =>
    (await c.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo) VALUES ($1, 'MICROSOFT', 'Papéis', $2) RETURNING id", [org, tenant])).rows[0].id,
  );
  conta = await naOrganizacao(coletor, async (c) =>
    (await c.query("INSERT INTO conta (organizacao_id, conector_id, id_externo, tipo) VALUES ($1, $2, 'u-papel', 'USUARIO') RETURNING id", [org, conector])).rows[0].id,
  );
});

afterAll(async () => {
  await app.end();
  await coletor.end();
  await dona.end();
});

describe("atributos das roles", () => {
  it("coletor e web: sem superusuário, sem BYPASSRLS, sem herança e sem pertencer a outra role da aplicação", async () => {
    const roles = (await dona.query("SELECT rolname, rolsuper, rolbypassrls, rolinherit, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname", [[WEB, COLETOR]])).rows;
    expect(roles).toHaveLength(2);
    for (const r of roles) expect(r).toMatchObject({ rolsuper: false, rolbypassrls: false, rolinherit: false, rolcreaterole: false, rolcreatedb: false });
    const membros = (await dona.query(
      "SELECT r.rolname AS papel, m.rolname AS membro FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member WHERE m.rolname = ANY($1)",
      [[WEB, COLETOR]],
    )).rows;
    expect(membros).toEqual([]);
  });

  it("cada processo fala com o banco com a própria role", async () => {
    expect((await app.query("SELECT current_user AS r")).rows[0].r).toBe(WEB);
    expect((await coletor.query("SELECT current_user AS r")).rows[0].r).toBe(COLETOR);
  });
});

describe("web (governorweb_app)", () => {
  it("lê os dados coletados, mas não grava", async () => {
    for (const t of ["pessoa", "conta", "grupo", "conta_grupo", "papel_atribuido", "licenca", "aplicativo", "credencial_aplicativo", "dispositivo", "dispositivo_conta", "evento", "constatacao"]) {
      expect(await tabela(WEB, t, "SELECT"), `SELECT ${t}`).toBe(true);
      expect(await tabela(WEB, t, "INSERT"), `INSERT ${t}`).toBe(false);
      expect(await tabela(WEB, t, "DELETE"), `DELETE ${t}`).toBe(false);
    }
    await expect(naOrganizacao(app, (c) => c.query("INSERT INTO pessoa (organizacao_id, nome_exibicao) VALUES ($1, 'forjada')", [org]))).rejects.toMatchObject({ code: "42501" });
    await expect(naOrganizacao(app, (c) => c.query("INSERT INTO conta (organizacao_id, conector_id, id_externo, tipo) VALUES ($1, $2, 'forjada', 'USUARIO')", [org, conector]))).rejects.toMatchObject({ code: "42501" });
    await expect(naOrganizacao(app, (c) => c.query("UPDATE conta SET habilitada = false, mfa_registrado = true WHERE id = $1", [conta]))).rejects.toMatchObject({ code: "42501" });
  });

  it("só fixa o vínculo da conta com a pessoa (tela de identidade)", async () => {
    expect(await coluna(WEB, "conta", "pessoa_id", "UPDATE")).toBe(true);
    expect(await coluna(WEB, "conta", "pessoa_fixada", "UPDATE")).toBe(true);
    expect(await coluna(WEB, "conta", "dados", "UPDATE")).toBe(false);
    expect((await naOrganizacao(app, (c) => c.query("UPDATE conta SET pessoa_fixada = true WHERE id = $1", [conta]))).rowCount).toBe(1);
  });

  it("LEITOR não enfileira coleta, nem direto no banco", async () => {
    const leitor = (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, 'Leitor papéis') AS id", [randomUUID(), `${randomUUID().slice(0, 6)}@exemplo.test`])).rows[0].id;
    await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'LEITOR')", [org, leitor]);
    const c = await app.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.org_id', $1, true), set_config('app.operador_id', $2, true)", [org, leitor]);
      await expect(c.query("INSERT INTO coleta (organizacao_id, conector_id, solicitada_por) VALUES ($1, $2, $3)", [org, conector, leitor])).rejects.toThrow(/row-level security/);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("enfileira coletas em nome próprio, mas não forja estado, não as encerra nem as reivindica", async () => {
    for (const col of ["organizacao_id", "conector_id", "solicitada_por", "modo", "origem"]) expect(await coluna(WEB, "coleta", col, "INSERT"), col).toBe(true);
    for (const col of ["estado", "criada_em", "iniciada_em", "concluida_em", "tentativas", "resumo", "erro"]) expect(await coluna(WEB, "coleta", col, "INSERT"), col).toBe(false);
    expect(await tabela(WEB, "coleta", "UPDATE")).toBe(false);
    // Coleta concluída forjada no histórico: recusada.
    await expect(
      naOrganizacao(app, (c) => c.query("INSERT INTO coleta (organizacao_id, conector_id, solicitada_por, estado, concluida_em, resumo) VALUES ($1, $2, $3, 'CONCLUIDA', now(), '{\"contas\": 999}')", [org, conector, admin])),
    ).rejects.toMatchObject({ code: "42501" });
    // Em nome de outro operador ou como se fosse agendada: recusada pela policy.
    const outro = (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, 'Outro') AS id", [randomUUID(), `${randomUUID().slice(0, 6)}@exemplo.test`])).rows[0].id;
    await expect(naOrganizacao(app, (c) => c.query("INSERT INTO coleta (organizacao_id, conector_id, solicitada_por) VALUES ($1, $2, $3)", [org, conector, outro]))).rejects.toThrow(/row-level security/);
    await expect(naOrganizacao(app, (c) => c.query("INSERT INTO coleta (organizacao_id, conector_id, solicitada_por, origem) VALUES ($1, $2, $3, 'AGENDADA')", [org, conector, admin]))).rejects.toThrow(/row-level security/);
    const id = await naOrganizacao(app, async (c) => (await c.query("INSERT INTO coleta (organizacao_id, conector_id, solicitada_por) VALUES ($1, $2, $3) RETURNING id", [org, conector, admin])).rows[0].id);
    await expect(naOrganizacao(app, (c) => c.query("UPDATE coleta SET estado = 'CONCLUIDA' WHERE id = $1", [id]))).rejects.toMatchObject({ code: "42501" });
    await expect(app.query("SELECT * FROM coleta_reivindicar()")).rejects.toMatchObject({ code: "42501" });
    await dona.query("DELETE FROM coleta WHERE id = $1", [id]);
  });

  it("cadastra e agenda conectores, mas não mexe no estado nem na última coleta (janela da timeline)", async () => {
    for (const col of ["agendamento_horas", "agendado_por", "agendado_em"]) expect(await coluna(WEB, "conector", col, "UPDATE"), col).toBe(true);
    for (const col of ["estado", "ultima_coleta_em", "ultimo_erro", "nome", "identificador_externo", "configuracao", "organizacao_id", "tipo"]) expect(await coluna(WEB, "conector", col, "UPDATE"), col).toBe(false);
    for (const col of ["estado", "ultima_coleta_em", "ultimo_erro", "criado_em"]) expect(await coluna(WEB, "conector", col, "INSERT"), col).toBe(false);
    await expect(naOrganizacao(app, (c) => c.query("UPDATE conector SET estado = 'ATIVO', ultima_coleta_em = now(), ultimo_erro = NULL WHERE id = $1", [conector]))).rejects.toMatchObject({ code: "42501" });
  });

  it("registra só ações do painel, em nome do operador do contexto", async () => {
    const inserir = (pool: Pool, acao: string, operador: string | null) =>
      naOrganizacao(pool, (c) =>
        c.query(
          "INSERT INTO registro_auditoria (organizacao_id, operador_id, acao, alvo_tipo, alvo_id, detalhes, seq, criado_em, hash_anterior, hash) VALUES ($1, $2, $3, 'TESTE', 'x', '{}', 0, now(), '\\x', '\\x')",
          [org, operador, acao],
        ),
      );
    await inserir(app, "RETENCAO_ALTERADA", admin);
    await expect(inserir(app, "COLETA_CONCLUIDA", admin)).rejects.toThrow(/row-level security/);
    const outro = (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, 'Outro 2') AS id", [randomUUID(), `${randomUUID().slice(0, 6)}@exemplo.test`])).rows[0].id;
    await expect(inserir(app, "RETENCAO_ALTERADA", outro)).rejects.toThrow(/row-level security/);
    // O coletor só registra coleta e teste de conector: não forja ação do painel.
    await inserir(coletor, "COLETA_CONCLUIDA", admin);
    for (const acao of ["TOKEN_API_REVOGADO", "PESSOA_VINCULADA", "RETENCAO_ALTERADA", "LOGIN"]) await expect(inserir(coletor, acao, admin), acao).rejects.toThrow(/row-level security/);
    // Variações que pareceriam a ação de outra role na tela: recusadas (lista de permissão e formato).
    // Login, MFA e sessão vão para evento_seguranca, não para a trilha: a web também não os grava aqui.
    for (const acao of ["COLETA_CONCLUIDA ", "coleta_concluida", "IDENTIFICADOR_AUTORIZADO", "ACAO_INVENTADA", "LOGIN", "TOTP_FALHOU", "CONECTOR_ATUALIZADO"]) await expect(inserir(app, acao, admin), acao).rejects.toThrow(/row-level security|check constraint/);
  });

  it("cada ação da trilha tem um dono definido (web, coletor ou dona)", async () => {
    const pools: [string, Pool][] = [["web", app], ["coletor", coletor], ["dona", dona]];
    for (const acao of ACOES_AUDITORIA) {
      const donos: string[] = [];
      for (const [nome, pool] of pools) {
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.org_id', $1, true), set_config('app.operador_id', $2, true)", [org, admin]);
          await c.query("SAVEPOINT s");
          try {
            await c.query("INSERT INTO registro_auditoria (organizacao_id, operador_id, acao, alvo_tipo, alvo_id, detalhes, seq, criado_em, hash_anterior, hash) VALUES ($1, NULL, $2, 'TESTE', 'x', '{}', 0, now(), '\\x', '\\x')", [org, acao]);
            donos.push(nome);
          } catch {
            await c.query("ROLLBACK TO SAVEPOINT s");
          }
        } finally {
          await c.query("ROLLBACK");
          c.release();
        }
      }
      // Única ação com dois donos: a revogação manual (web) e a automática de quem deixou de ser ADMIN (trigger, dona).
      if (acao === "TOKEN_API_REVOGADO") expect(donos, acao).toEqual(["web", "dona"]);
      else expect(donos, acao).toHaveLength(1);
    }
  });

  it("não chama as funções do coletor", async () => {
    for (const f of [
      "coleta_reivindicar()",
      "coleta_agendar_vencidas()",
      "coleta_aplicar_retencao()",
      "coletor_heartbeat(text, text)",
      "evento_garantir_particao(timestamptz)",
      "evento_aplicar_retencao()",
      "evento_aplicar_retencao_todas()",
      "evento_contar_logins_legados(text[], timestamptz)",
      "auditoria_cabecas()",
      "auditoria_ancora_registrar(uuid, bigint, bytea, text[])",
    ]) expect(await funcao(WEB, f), f).toBe(false);
    await expect(app.query("SELECT coletor_heartbeat('web-fingindo', '')")).rejects.toMatchObject({ code: "42501" });
  });
});

describe("coletor (governorweb_coletor)", () => {
  it("não lê MFA, sessões, eventos de segurança, tokens, operadores, organizações nem a timeline", async () => {
    for (const t of ["operador", "operador_mfa", "evento_seguranca", "token_api", "coletor_instancia", "auditoria_ancora", "organizacao", "evento"]) {
      expect(await tabela(COLETOR, t, "SELECT"), `SELECT ${t}`).toBe(false);
    }
    await expect(naOrganizacao(coletor, (c) => c.query("SELECT * FROM operador_mfa"))).rejects.toMatchObject({ code: "42501" });
    await expect(naOrganizacao(coletor, (c) => c.query("SELECT prefixo FROM token_api"))).rejects.toMatchObject({ code: "42501" });
  });

  it("não altera membros, autorizações, retenção, nem cria ou apaga conectores e coletas", async () => {
    for (const [t, privs] of [
      ["membro", ["INSERT", "UPDATE", "DELETE"]],
      ["identificador_autorizado", ["INSERT", "UPDATE", "DELETE"]],
      ["conector", ["INSERT", "DELETE"]],
      ["coleta", ["INSERT", "DELETE"]],
      ["organizacao", ["UPDATE"]],
      ["registro_auditoria", ["UPDATE", "DELETE"]],
      ["evento", ["UPDATE", "DELETE"]],
    ] as const) {
      for (const p of privs) expect(await tabela(COLETOR, t, p), `${p} ${t}`).toBe(false);
    }
    await expect(naOrganizacao(coletor, (c) => c.query("UPDATE membro SET papel = 'ADMIN' WHERE organizacao_id = $1", [org]))).rejects.toMatchObject({ code: "42501" });
    await expect(naOrganizacao(coletor, (c) => c.query("DELETE FROM conector WHERE id = $1", [conector]))).rejects.toMatchObject({ code: "42501" });
  });

  it("não desfaz o vínculo manual da conta com a pessoa", async () => {
    expect(await coluna(COLETOR, "conta", "pessoa_id", "UPDATE")).toBe(true);
    expect(await coluna(COLETOR, "conta", "pessoa_fixada", "UPDATE")).toBe(false);
    await expect(naOrganizacao(coletor, (c) => c.query("UPDATE conta SET pessoa_fixada = false, pessoa_id = NULL WHERE id = $1", [conta]))).rejects.toMatchObject({ code: "42501" });
    // Com o vínculo fixado pela web, o coletor não troca a pessoa nem cria conta já fixada.
    const [p1, p2] = await naOrganizacao(coletor, async (c) => [
      (await c.query("INSERT INTO pessoa (organizacao_id, nome_exibicao) VALUES ($1, 'P1') RETURNING id", [org])).rows[0].id,
      (await c.query("INSERT INTO pessoa (organizacao_id, nome_exibicao) VALUES ($1, 'P2') RETURNING id", [org])).rows[0].id,
    ]);
    await naOrganizacao(app, (c) => c.query("UPDATE conta SET pessoa_id = $1, pessoa_fixada = true WHERE id = $2", [p1, conta]));
    await expect(naOrganizacao(coletor, (c) => c.query("UPDATE conta SET pessoa_id = $1 WHERE id = $2", [p2, conta]))).rejects.toThrow(/vínculo fixado/);
    expect((await naOrganizacao(coletor, (c) => c.query("UPDATE conta SET dados = '{}' WHERE id = $1", [conta]))).rowCount).toBe(1);
    await expect(
      naOrganizacao(coletor, (c) => c.query("INSERT INTO conta (organizacao_id, conector_id, id_externo, tipo, pessoa_id, pessoa_fixada) VALUES ($1, $2, 'fixada-forjada', 'USUARIO', $3, true)", [org, conector, p2])),
    ).rejects.toThrow(/vínculo fixado/);
  });

  it("no conector, só o estado da última coleta: nome, configuração e agendamento ficam com a web", async () => {
    for (const col of ["estado", "ultima_coleta_em", "ultimo_erro"]) expect(await coluna(COLETOR, "conector", col, "UPDATE"), col).toBe(true);
    for (const col of ["nome", "identificador_externo", "configuracao", "agendamento_horas", "agendado_por", "organizacao_id"]) expect(await coluna(COLETOR, "conector", col, "UPDATE"), col).toBe(false);
    await expect(naOrganizacao(coletor, (c) => c.query("UPDATE conector SET configuracao = '{\"adminDelegado\": \"x@y\"}' WHERE id = $1", [conector]))).rejects.toMatchObject({ code: "42501" });
    expect((await naOrganizacao(coletor, (c) => c.query("UPDATE conector SET ultimo_erro = NULL WHERE id = $1", [conector]))).rowCount).toBe(1);
  });

  it("não chama as funções de login, sessão, token nem a remoção de eventos de conector", async () => {
    for (const f of ["operador_registrar_login(text, text, text, text)", "operador_revogar_sessoes()", "token_api_resolver(bytea)", "evento_apagar_do_conector(uuid)"]) {
      expect(await funcao(COLETOR, f), f).toBe(false);
    }
    await expect(coletor.query("SELECT operador_registrar_login('ENTRA', 'x', 'x@y.test', 'x')")).rejects.toMatchObject({ code: "42501" });
  });

  it("continua preso à organização do contexto (RLS vale igual)", async () => {
    const outra = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Outra papéis ${randomUUID().slice(0, 6)}`])).rows[0].id;
    await expect(naOrganizacao(coletor, (c) => c.query("INSERT INTO pessoa (organizacao_id, nome_exibicao) VALUES ($1, 'intrusa')", [outra]))).rejects.toThrow(/row-level security/);
    expect((await coletor.query("SELECT count(*)::int AS n FROM conta")).rows[0].n).toBe(0);
  });
});
