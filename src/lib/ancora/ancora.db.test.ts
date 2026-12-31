/**
 * Âncora externa da cadeia de auditoria (E1) contra PostgreSQL real.
 *
 * Cenários de ataque da role dona: reescrever um registro e recalcular todos os hashes; alterar
 * o conteúdo sem mexer no hash e trocar as funções do banco que conferem a cadeia; cortar o fim
 * do log. A cadeia recalculada em Node e a âncora guardada fora denunciam os três.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";

vi.mock("server-only", () => ({}));
const { Ancorador } = await import("@/lib/ancora/exportar");
const { verificarAncoras } = await import("@/lib/ancora/verificar");
const { montarDocumento } = await import("@/lib/ancora/documento");
const { conferirTrecho, HASH_INICIAL, sqlConfigurarSessao, sqlLinhas, SQL_TIPO_TABELA } = await import("@/lib/ancora/cadeia");
const { testemunhar } = await import("@/lib/ancora/testemunha");
const { cabecaAuditoriaDaOrganizacao, lerLinhasAuditoria, tipoTabelaAuditoria } = await import("@/lib/db/prisma");
import type { DocumentoAncora } from "@/lib/ancora/documento";
import type { DestinoAncora } from "@/lib/ancora/destinos";
import type { LinhaAuditoria } from "@/lib/ancora/cadeia";
import type { LeitorCadeia } from "@/lib/ancora/verificar";
import { poolColetor } from "@/test/papeis";

const urlApp = process.env.DATABASE_URL;
const urlDona = process.env.DATABASE_URL_MIGRATE;
if (!urlApp || !urlDona) throw new Error("Defina DATABASE_URL e DATABASE_URL_MIGRATE para os testes de banco.");
const app = new Pool({ connectionString: urlApp, max: 3 });
const dona = new Pool({ connectionString: urlDona, max: 2 });
// Âncora, verificação e cabeças rodam no processo coletor, com a role dele (issue #52).
const coletor = poolColetor(3);

let orgA: string;
let orgB: string;
let orgC: string;

async function naOrganizacao<T>(pool: Pool, org: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.org_id', $1, true)", [org]);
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

const auditar = (org: string, detalhes = '{"dias": 90}', ip: string | null = null) =>
  naOrganizacao(app, org, (c) =>
    c.query(
      `INSERT INTO registro_auditoria (organizacao_id, operador_id, acao, alvo_tipo, alvo_id, detalhes, ip, seq, criado_em, hash_anterior, hash)
       VALUES ($1, NULL, 'RETENCAO_ALTERADA', 'ORGANIZACAO', $2, $3::jsonb, $4::inet, 0, now(), '\\x'::bytea, '\\x'::bytea)`,
      [org, `alvo "${randomUUID().slice(0, 4)}"`, detalhes, ip],
    ),
  );

/** Leitor como o do verificador: transação só leitura, search_path só no pg_catalog. */
const leitor: LeitorCadeia = {
  async tipoTabela() {
    return (await coletor.query<{ tipo: string }>({ text: SQL_TIPO_TABELA.text, values: SQL_TIPO_TABELA.values })).rows[0]?.tipo ?? null;
  },
  async linhas(org, depoisDe, limite) {
    const c = await coletor.connect();
    try {
      await c.query("BEGIN READ ONLY");
      const conf = sqlConfigurarSessao(org);
      await c.query({ text: conf.text, values: conf.values });
      const q = sqlLinhas(org, depoisDe, limite);
      return (await c.query<LinhaAuditoria>({ text: q.text, values: q.values })).rows;
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  },
  async cabecas() {
    return (await coletor.query<{ o: string; s: string }>("SELECT organizacao_id::text AS o, seq::text AS s FROM auditoria_cabecas()")).rows.map((l) => ({ organizacaoId: l.o, seq: BigInt(l.s) }));
  },
};

let organizacoesVisiveis: () => Promise<string[]> = async () =>
  (await coletor.query("SELECT organizacao_id FROM auditoria_cabecas()")).rows.map((l) => l.organizacao_id as string).filter((o) => [orgA, orgB, orgC].includes(o));

const dependencias = {
  organizacoes: () => organizacoesVisiveis(),
  linhas: leitor.linhas,
  tipoTabela: leitor.tipoTabela,
  registrar: async (org: string, seq: bigint, hash: Uint8Array, destinos: string[]) => {
    await naOrganizacao(coletor, org, (c) => c.query("SELECT auditoria_ancora_registrar($1, $2, $3, $4)", [org, seq.toString(), Buffer.from(hash), destinos]));
  },
  agora: () => new Date(),
};

/** Destino em memória (faz o papel do Blob imutável no teste). */
function memoria(): DestinoAncora & { docs: DocumentoAncora[] } {
  const docs: DocumentoAncora[] = [];
  return { nome: "arquivo", docs, async gravar(d) { docs.push(d); } };
}

async function ancoraAtual(org: string): Promise<DocumentoAncora> {
  const l = await naOrganizacao(app, org, async (c) => (await c.query("SELECT seq, hash, criado_em FROM registro_auditoria ORDER BY seq DESC LIMIT 1")).rows[0]);
  return montarDocumento({ organizacaoId: org, seq: BigInt(l.seq), hash: l.hash, cabecaEm: l.criado_em }, new Date());
}

/** A dona tira RLS e trigger e roda `sql` (o ataque descrito na E1). */
async function comoDonaSemProtecao(sql: (c: PoolClient) => Promise<unknown>) {
  const c = await dona.connect();
  try {
    await c.query("BEGIN");
    await c.query("ALTER TABLE registro_auditoria NO FORCE ROW LEVEL SECURITY");
    await c.query("ALTER TABLE registro_auditoria DISABLE TRIGGER registro_auditoria_imutavel");
    await sql(c);
    await c.query("ALTER TABLE registro_auditoria ENABLE TRIGGER registro_auditoria_imutavel");
    await c.query("ALTER TABLE registro_auditoria FORCE ROW LEVEL SECURITY");
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

const recalcularHashes = (org: string) => `DO $$
  DECLARE r registro_auditoria%ROWTYPE; anterior bytea := '\\x0000000000000000000000000000000000000000000000000000000000000000'::bytea;
  BEGIN
    FOR r IN SELECT * FROM registro_auditoria WHERE organizacao_id = '${org}'::uuid ORDER BY seq LOOP
      r.hash_anterior := anterior;
      r.hash := sha256(anterior || convert_to(auditoria_texto_canonico(r), 'UTF8'));
      UPDATE registro_auditoria SET hash_anterior = r.hash_anterior, hash = r.hash WHERE id = r.id;
      anterior := r.hash;
    END LOOP;
  END $$`;

const verificar = (ancoras: DocumentoAncora[], org: string, opcoes: { atrasoMaximoMs?: number; agora?: Date } = {}) =>
  verificarAncoras(ancoras, leitor, { somente: org, ...opcoes }).then((r) => r.resultados[0]);

beforeAll(async () => {
  const nova = async (nome: string) => (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`${nome} ${randomUUID().slice(0, 6)}`])).rows[0].id as string;
  orgA = await nova("Âncora A");
  orgB = await nova("Âncora B");
  orgC = await nova("Âncora C");
  // Conteúdo difícil para o texto canônico: acento, aspas, barra, quebra de linha, número decimal, aninhado, IP.
  await auditar(orgA, String.raw`{"motivo": "ação \"urgente\"\\nlinha 2 \\ fim", "valor": 1.50, "lista": [1, {"z": null, "a": "é"}], "emoji": "🔒"}`, "10.0.0.7");
  await auditar(orgA, "{}", "2001:db8::1");
  await auditar(orgA);
  await auditar(orgB);
  await auditar(orgC);
});

afterAll(async () => {
  await app.end();
  await coletor.end();
  await dona.end();
});

describe("texto canônico recalculado fora do banco", () => {
  it("bate com o hash do trigger em registros com acento, aspas, escapes, decimais, aninhados e IPv4/IPv6", async () => {
    const linhas = await leitor.linhas(orgA, 0n, 100);
    expect(linhas).toHaveLength(3);
    const r = conferirTrecho({ seq: 0n, hash: HASH_INICIAL }, linhas);
    expect(r.ok).toBe(true);
  });
});

describe("rotina do coletor (Ancorador)", () => {
  it("exporta todas as organizações, repete só o batimento sem mudança e confere a continuidade na mudança", async () => {
    const destino = memoria();
    const ancorador = new Ancorador([destino], dependencias);
    expect(await ancorador.rodada()).toMatchObject({ exportadas: 3, falhas: 0, divergencias: 0 });
    expect(destino.docs.map((d) => d.organizacaoId).sort()).toEqual([orgA, orgB, orgC].sort());
    expect(await ancorador.rodada()).toMatchObject({ exportadas: 0, inalteradas: 3 });
    await auditar(orgA);
    expect(await ancorador.rodada()).toMatchObject({ exportadas: 1, inalteradas: 2 });
    expect(destino.docs.at(-1)).toMatchObject({ organizacaoId: orgA, seq: "4" });
  });

  it("a dona reescreve e recalcula os hashes: divergência, nada é gravado nem registrado", async () => {
    const destino = memoria();
    const ancorador = new Ancorador([destino], dependencias);
    await ancorador.rodada();
    const antes = destino.docs.length;
    await comoDonaSemProtecao(async (c) => {
      await c.query(`UPDATE registro_auditoria SET detalhes = '{"dias": 3650}'::jsonb WHERE organizacao_id = $1 AND seq = 1`, [orgB]);
      await c.query(recalcularHashes(orgB));
    });
    await auditar(orgB);
    const r = await ancorador.rodada();
    expect(r.divergencias).toBe(1);
    expect(destino.docs.length).toBe(antes);
    const registradas = (await naOrganizacao(app, orgB, (c) => c.query("SELECT seq FROM auditoria_ancora"))).rows.map((l) => String(l.seq));
    expect(registradas).not.toContain("2");
  });

  it("corte do fim do log: divergência (a cabeça voltou)", async () => {
    const ancorador = new Ancorador([memoria()], dependencias);
    await auditar(orgC);
    await ancorador.rodada();
    await comoDonaSemProtecao((c) => c.query("DELETE FROM registro_auditoria WHERE organizacao_id = $1 AND seq = 2", [orgC]));
    expect((await ancorador.rodada()).divergencias).toBe(1);
  });

  it("a função do banco congela ou omite a organização: o coletor lê os registros até o fim e ancora mesmo assim", async () => {
    const destino = memoria();
    const ancorador = new Ancorador([destino], dependencias);
    await ancorador.rodada();
    const original = organizacoesVisiveis;
    organizacoesVisiveis = async () => []; // a dona redefiniu auditoria_cabecas() para não listar ninguém
    try {
      await auditar(orgA);
      await auditar(orgA);
      const r = await ancorador.rodada();
      expect(r.exportadas).toBeGreaterThanOrEqual(1);
      const ultima = await ancoraAtual(orgA);
      expect(destino.docs.at(-1)).toMatchObject({ organizacaoId: orgA, seq: ultima.seq, hash: ultima.hash });
    } finally {
      organizacoesVisiveis = original;
    }
  });

  it("âncora plantada no Blob (seq maior, hash forjado) ou de sequência que não existe: divergência na partida", async () => {
    const legitima = await ancoraAtual(orgA);
    const plantada = { organizacaoId: orgA, seq: legitima.seq, hash: "0".repeat(64) };
    const a1 = new Ancorador([memoria()], dependencias);
    a1.carregar([legitima, plantada]);
    expect((await a1.rodada()).divergencias).toBeGreaterThanOrEqual(1);
    const a2 = new Ancorador([memoria()], dependencias);
    a2.carregar([legitima, { organizacaoId: orgA, seq: (BigInt(legitima.seq) + 100n).toString(), hash: "1".repeat(64) }]);
    expect((await a2.rodada()).divergencias).toBeGreaterThanOrEqual(1);
    const a3 = new Ancorador([memoria()], dependencias);
    a3.carregar([legitima]);
    expect(await a3.rodada()).toMatchObject({ divergencias: 0 });
  });

  it("destino durável que falha: a cabeça vai ao log, mas não é registrada e volta na próxima rodada", async () => {
    await auditar(orgA);
    let falhar = true;
    const instavel: DestinoAncora = { nome: "blob", async gravar() { if (falhar) throw new Error("indisponível"); } };
    const ancorador = new Ancorador([instavel], dependencias);
    expect((await ancorador.rodada()).falhas).toBeGreaterThanOrEqual(1);
    falhar = false;
    expect((await ancorador.rodada()).exportadas).toBeGreaterThanOrEqual(1);
  });
});

describe("auditoria_ancora_registrar", () => {
  it("só na organização ativa, com destinos válidos e cabeça existente; repetir não duplica", async () => {
    const a = await ancoraAtual(orgA);
    const hash = Buffer.from(a.hash, "hex");
    await expect(naOrganizacao(coletor, orgB, (c) => c.query("SELECT auditoria_ancora_registrar($1, $2, $3, ARRAY['log'])", [orgA, a.seq, hash]))).rejects.toMatchObject({ code: "GW403" });
    await expect(coletor.query("SELECT auditoria_ancora_registrar($1, $2, $3, ARRAY['log'])", [orgA, a.seq, hash])).rejects.toMatchObject({ code: "GW403" });
    await expect(naOrganizacao(coletor, orgA, (c) => c.query("SELECT auditoria_ancora_registrar($1, $2, $3, ARRAY[NULL, NULL]::text[])", [orgA, a.seq, hash]))).rejects.toMatchObject({ code: "23514" });
    await expect(naOrganizacao(coletor, orgA, (c) => c.query("SELECT auditoria_ancora_registrar($1, 999, $2, ARRAY['log'])", [orgA, hash]))).rejects.toMatchObject({ code: "GW403" });
    // Quem lê a tabela é a tela (web); o coletor só registra pela função.
    const contar = async () => Number((await naOrganizacao(app, orgA, (c) => c.query("SELECT count(*) AS n FROM auditoria_ancora WHERE seq = $1", [a.seq]))).rows[0].n);
    await naOrganizacao(coletor, orgA, (c) => c.query("SELECT auditoria_ancora_registrar($1, $2, $3, ARRAY['log'])", [orgA, a.seq, hash]));
    const n = await contar();
    await naOrganizacao(coletor, orgA, (c) => c.query("SELECT auditoria_ancora_registrar($1, $2, $3, ARRAY['log'])", [orgA, a.seq, hash]));
    expect(await contar()).toBe(n);
    // A web não registra âncora (issue #52): só o coletor.
    await expect(naOrganizacao(app, orgA, (c) => c.query("SELECT auditoria_ancora_registrar($1, $2, $3, ARRAY['log'])", [orgA, a.seq, hash]))).rejects.toMatchObject({ code: "42501" });
    await expect(app.query("SELECT organizacao_id FROM auditoria_cabecas()")).rejects.toMatchObject({ code: "42501" });
  });

  it("a aplicação só lê as âncoras da própria organização e não grava nem apaga direto", async () => {
    const deA = await naOrganizacao(app, orgA, async (c) => (await c.query("SELECT organizacao_id FROM auditoria_ancora")).rows);
    expect(deA.length).toBeGreaterThan(0);
    expect(deA.every((l) => l.organizacao_id === orgA)).toBe(true);
    await expect(
      naOrganizacao(app, orgA, (c) => c.query("INSERT INTO auditoria_ancora (organizacao_id, seq, hash, cabeca_em, destinos) VALUES ($1, 1, decode(repeat('ab', 32), 'hex'), now(), ARRAY['log'])", [orgA])),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(dona.query("DELETE FROM auditoria_ancora WHERE organizacao_id = $1", [orgA])).rejects.toMatchObject({ code: "42501" });
    await expect(
      naOrganizacao(coletor, orgA, (c) => c.query("INSERT INTO auditoria_ancora (organizacao_id, seq, hash, cabeca_em, destinos) VALUES ($1, 1, decode(repeat('ab', 32), 'hex'), now(), ARRAY['log'])", [orgA])),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe("verificação contra âncoras externas", () => {
  it("cadeia íntegra passa, com várias âncoras", async () => {
    const meio = await ancoraAtual(orgA);
    await auditar(orgA);
    const fim = await ancoraAtual(orgA);
    expect(await verificar([meio, fim], orgA)).toMatchObject({ organizacaoId: orgA, integra: true, problemas: [] });
  });

  it("organização com registros e sem nenhuma âncora, e âncoras conflitantes: falha", async () => {
    expect((await verificar([], orgA))?.problemas.join(" ")).toMatch(/nenhuma âncora/);
    const a = await ancoraAtual(orgA);
    expect((await verificar([a, { ...a, hash: "0".repeat(64) }], orgA))?.integra).toBe(false);
  });

  it("registros novos sem âncora além do limite: falha (ancoragem suprimida)", async () => {
    const a = await ancoraAtual(orgA);
    await auditar(orgA);
    expect((await verificar([a], orgA))?.integra).toBe(true);
    const r = await verificar([a], orgA, { agora: new Date(Date.now() + 4 * 3_600_000) });
    expect(r?.problemas.join(" ")).toMatch(/sem âncora externa desde/);
  });

  it("a dona altera o conteúdo sem mexer no hash e troca as funções de conferência: o recálculo fora do banco pega", async () => {
    const antes = await ancoraAtual(orgA);
    const originais = (await dona.query("SELECT pg_get_functiondef('public.auditoria_verificar_cadeia(bigint, bytea)'::regprocedure) AS d1, pg_get_functiondef('public.auditoria_texto_canonico(public.registro_auditoria)'::regprocedure) AS d2")).rows[0];
    try {
      await comoDonaSemProtecao(async (c) => {
        await c.query(`UPDATE registro_auditoria SET acao = 'FORJADO', detalhes = '{"apagado": true}'::jsonb WHERE organizacao_id = $1 AND seq = 2`, [orgA]);
        await c.query("CREATE OR REPLACE FUNCTION public.auditoria_verificar_cadeia(p_seq_esperado bigint DEFAULT NULL, p_hash_esperado bytea DEFAULT NULL) RETURNS bigint LANGUAGE sql AS $f$ SELECT NULL::bigint $f$");
      });
      // A função do banco diz que está tudo bem...
      expect((await naOrganizacao(app, orgA, (c) => c.query("SELECT auditoria_verificar_cadeia() AS q"))).rows[0].q).toBeNull();
      // ...o verificador, que não usa função do banco, não.
      const r = await verificar([antes], orgA);
      expect(r?.integra).toBe(false);
      expect(r?.problemas.join(" ")).toMatch(/quebra na sequência 2/);
    } finally {
      await dona.query(originais.d1);
      await dona.query(originais.d2);
    }
  });

  it("a dona reescreve e recalcula os hashes: a âncora antiga denuncia; corte do fim também", async () => {
    // orgB foi reescrita no teste do Ancorador: a âncora de antes da reescrita já não bate.
    const linhaOriginal = { seq: "1", hash: "f".repeat(64) };
    const r = await verificar([montarDocumento({ organizacaoId: orgB, seq: 1n, hash: Buffer.from(linhaOriginal.hash, "hex"), cabecaEm: new Date() }, new Date())], orgB);
    expect(r?.problemas.join(" ")).toMatch(/outro hash no banco/);
    const futura = montarDocumento({ organizacaoId: orgC, seq: 50n, hash: Buffer.alloc(32, 1), cabecaEm: new Date() }, new Date());
    expect((await verificar([futura], orgC))?.problemas.join(" ")).toMatch(/não existe mais no banco/);
  });

  it("confere que registro_auditoria é tabela comum", async () => {
    expect(await leitor.tipoTabela()).toBe("r");
  });
});

describe("testemunha da web (issue #52)", () => {
  // Mesmas funções que a tela usa, com a role da web (DATABASE_URL): sem nenhuma função do coletor.
  const leitorWeb = (org: string): LeitorCadeia => ({
    tipoTabela: tipoTabelaAuditoria,
    linhas: lerLinhasAuditoria,
    cabecas: async () => {
      const seq = await cabecaAuditoriaDaOrganizacao(org);
      return seq === null ? [] : [{ organizacaoId: org, seq }];
    },
  });
  const blobCom = (docs: DocumentoAncora[]) => async () => ({ ancoras: docs, anomalias: [] });

  it("a role da web recalcula a cadeia sozinha: confere com a âncora certa e acusa a forjada", async () => {
    // Organização própria: as de cima foram adulteradas de propósito pelos testes de ataque.
    const org = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Testemunha ${randomUUID().slice(0, 6)}`])).rows[0].id as string;
    await auditar(org);
    await auditar(org, '{"motivo": "ação \\"teste\\"", "valor": 2.5}', "192.0.2.10");
    const a = await ancoraAtual(org);
    const url = "https://contaancora.blob.core.windows.net/ancora-auditoria";
    expect(await testemunhar(org, { url, leitor: leitorWeb(org), lerAncoras: blobCom([a]) })).toMatchObject({ situacao: "CONFERE", registros: "2", maiorSeqAncorada: "2" });
    const forjada = { ...a, hash: "ab".repeat(32) };
    expect((await testemunhar(org, { url, leitor: leitorWeb(org), lerAncoras: blobCom([forjada]) })).situacao).toBe("NAO_CONFERE");
  });

  it("a cabeça lida pela web respeita a organização do contexto", async () => {
    const deA = await cabecaAuditoriaDaOrganizacao(orgA);
    expect(deA).not.toBeNull();
    const semRegistros = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Testemunha vazia ${randomUUID().slice(0, 6)}`])).rows[0].id as string;
    expect(await cabecaAuditoriaDaOrganizacao(semRegistros)).toBeNull();
  });
});
