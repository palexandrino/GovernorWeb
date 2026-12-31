/**
 * Detecções (M12) contra PostgreSQL real: gravação pelo coletor sem ler a timeline, idempotência
 * entre coletas sobrepostas, quem vê a evidência (LGPD), triagem só por ADMIN e em nome próprio,
 * contagem para o score sem evidência, isolamento entre organizações e retenção.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { autorizarIdentificador } from "@/test/autorizacao";
import { comoColetor, poolColetor } from "@/test/papeis";
import type { EventoColetado, Snapshot } from "@/lib/coleta/tipos";

vi.mock("server-only", () => ({}));
const { comOrganizacao } = await import("@/lib/db/prisma");
const { persistirSnapshot } = await import("@/lib/identidade/persistir");
const { unificarPessoas } = await import("@/lib/identidade/unificar");
const { registrarDeteccoes } = await import("./gravar");
const { calcularRiscos } = await import("@/lib/risco/calcular");
const { registrarAuditoria } = await import("@/lib/auditoria");
const { calcularMetricas } = await import("@/lib/metricas/calcular");
import type { EventoParaDeteccao } from "./regras";

const urlApp = process.env.DATABASE_URL;
const urlDona = process.env.DATABASE_URL_MIGRATE;
if (!urlApp || !urlDona) throw new Error("Defina DATABASE_URL e DATABASE_URL_MIGRATE para os testes de banco.");
const app = new Pool({ connectionString: urlApp, max: 3 });
const dona = new Pool({ connectionString: urlDona, max: 2 });
const coletor = poolColetor(2);
const noColetor: typeof comOrganizacao = (ctx, fn, opcoes) => comoColetor(() => comOrganizacao(ctx, fn, opcoes));

const AGORA = new Date();
const min = (n: number) => new Date(AGORA.getTime() - 3 * 3_600_000 + n * 60_000);

let org: string;
let orgB: string;
let admin: string;
let leitor: string;
let leitorTimeline: string;
let adminB: string;
let conector: string;
let contaAna: string;
let pessoaAna: string;

const ctx = (operadorId: string, organizacaoId = org) => ({ organizacaoId, operadorId });

async function operador(nome: string): Promise<string> {
  return (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, $3) AS id", [randomUUID(), `${randomUUID().slice(0, 6)}@exemplo.test`, nome])).rows[0].id;
}

function login(id: string, quando: Date, pais: string, resultado: "SUCESSO" | "FALHA" = "SUCESSO", codigo = 0): EventoColetado {
  return {
    idExterno: id,
    ocorridoEm: quando,
    classeUid: 3002,
    atividade: "Login",
    resultado,
    atorIdExterno: "ana-id",
    atorLogin: "ana@demo.example",
    alvo: null,
    ip: "203.0.113.20",
    pais,
    cidade: null,
    aplicativo: "Office 365",
    fonte: "ENTRA_LOGIN",
    detalhes: { codigoErro: codigo },
  };
}

function snapshot(eventos: EventoColetado[]): Snapshot {
  return {
    contas: [
      { idExterno: "ana-id", login: "ana@demo.example", email: "ana@demo.example", nomeExibicao: "Ana Demo", tipo: "USUARIO", habilitada: true, ultimoLoginEm: null, criadaNaOrigemEm: null, matricula: null, departamento: null, cargo: null, mfaRegistrado: true, mfaResistentePhishing: false, mfaMetodos: [], dados: {} },
      { idExterno: "bruno-id", login: "bruno@demo.example", email: "bruno@demo.example", nomeExibicao: "Bruno Demo", tipo: "USUARIO", habilitada: true, ultimoLoginEm: null, criadaNaOrigemEm: null, matricula: null, departamento: null, cargo: null, mfaRegistrado: true, mfaResistentePhishing: false, mfaMetodos: [], dados: {} },
    ],
    grupos: [],
    papeis: [],
    licencas: [],
    eventos,
    avisos: [],
  };
}

/** A dona (dona das tabelas) altera dados com a RLS desligada: nenhuma role tem UPDATE dessas colunas. */
async function comoDonaSemRls(tabelas: string[], fn: (c: import("pg").PoolClient) => Promise<unknown>) {
  const c = await dona.connect();
  try {
    await c.query("BEGIN");
    for (const t of tabelas) await c.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    await fn(c);
    for (const t of tabelas) await c.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

/** Uma coleta como a do coletor: grava o snapshot, unifica e roda as detecções. */
async function coletar(eventos: EventoColetado[]) {
  return noColetor(
    ctx(admin),
    async (tx) => {
      const saida: { eventos?: EventoParaDeteccao[] } = {};
      await persistirSnapshot(tx, org, conector, snapshot(eventos), AGORA, saida);
      await unificarPessoas(tx, org);
      return registrarDeteccoes(tx, org, saida.eventos ?? []);
    },
    { timeoutMs: 60_000 },
  );
}

async function naOrganizacao<T>(pool: Pool, organizacao: string, operadorId: string | null, sql: string, valores: unknown[] = []): Promise<T[]> {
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
  org = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Detecções ${sufixo}`])).rows[0].id;
  orgB = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Outra ${sufixo}`])).rows[0].id;
  admin = await operador("Admin");
  leitor = await operador("Leitor");
  leitorTimeline = await operador("Leitor com timeline");
  adminB = await operador("Admin B");
  await dona.query(
    "INSERT INTO membro (organizacao_id, operador_id, papel, acesso_timeline) VALUES ($1, $2, 'ADMIN', false), ($1, $3, 'LEITOR', false), ($1, $4, 'LEITOR', true), ($5, $6, 'ADMIN', false)",
    [org, admin, leitor, leitorTimeline, orgB, adminB],
  );
  const tenant = randomUUID();
  await autorizarIdentificador(dona, org, "MICROSOFT", tenant);
  conector = await comOrganizacao(ctx(admin), async (tx) => (await tx.conector.create({ data: { organizacaoId: org, tipo: "MICROSOFT", nome: "Tenant demo", identificadorExterno: tenant } })).id);

  // Coleta 1: login no Brasil; coleta 2 (sobreposta): o mesmo login e outro na Rússia 40 min depois.
  expect((await coletar([login("l1", min(0), "BR")])).novas).toBe(0);
  const r2 = await coletar([login("l1", min(0), "BR"), login("l2", min(40), "RU")]);
  expect(r2.novas).toBe(1);
  const conta = await comOrganizacao(ctx(admin), (tx) => tx.conta.findFirstOrThrow({ where: { conectorId: conector, idExterno: "ana-id" }, select: { id: true, pessoaId: true } }));
  contaAna = conta.id;
  pessoaAna = conta.pessoaId as string;
}, 120_000);

// As organizações ficam: a trilha de auditoria é append-only (o CI recria o banco a cada execução).
afterAll(async () => {
  await Promise.all([app.end(), dona.end(), coletor.end()]);
});

describe("gravação pelo coletor", () => {
  it("a viagem impossível vem do estado da coleta anterior, sem ler a timeline", async () => {
    const d = await naOrganizacao<{ regra: string; conta_id: string; estado: string; detalhes: Record<string, unknown> }>(app, org, admin, "SELECT regra, conta_id, estado, detalhes FROM deteccao");
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ regra: "VIAGEM_IMPOSSIVEL", conta_id: contaAna, estado: "ABERTA", detalhes: { paisAnterior: "BR", paisAtual: "RU", minutos: 40 } });
    const u = await naOrganizacao<{ pais: string }>(coletor, org, null, "SELECT pais FROM deteccao_ultimo_login WHERE conta_id = $1", [contaAna]);
    expect(u).toEqual([{ pais: "RU" }]);
  });

  it("coleta repetida não duplica e uma rajada vista com outro gatilho é suprimida", async () => {
    expect((await coletar([login("l1", min(0), "BR"), login("l2", min(40), "RU")])).novas).toBe(0);
    const negado = (i: number, base: number) => login(`m${base}-${i}`, min(base + i), "RU", "FALHA", 500121);
    expect((await coletar(Array.from({ length: 6 }, (_, i) => negado(i, 60)))).novas).toBe(1);
    // A mesma rajada, vista a partir do segundo evento (coleta cortada em outro ponto): suprimida.
    expect((await coletar(Array.from({ length: 6 }, (_, i) => negado(i, 60)).slice(1).concat([negado(6, 60)]))).novas).toBe(0);
    const n = await naOrganizacao<{ n: string }>(app, org, admin, "SELECT count(*)::text AS n FROM deteccao WHERE regra = 'RAJADA_MFA'");
    expect(n[0]?.n).toBe("1");
  });

  it("evidência com texto externo enorme cabe na coluna (medido no Postgres) e não derruba a coleta", async () => {
    // 500 caracteres de 3 bytes no alvo (o teto que o conector aplica à coluna) e o mesmo no texto da concessão.
    const enorme = "應用程式應".repeat(100);
    const consentimento: EventoColetado = {
      idExterno: "consent-grande", ocorridoEm: min(100), classeUid: 6003, atividade: "Consent to application", resultado: "SUCESSO",
      atorIdExterno: "ana-id", atorLogin: "ana@demo.example", alvo: enorme, ip: null, pais: null, cidade: null, aplicativo: null, fonte: "ENTRA_AUDITORIA",
      detalhes: { permissoes: `[] => [[Scope: Mail.ReadWrite ${enorme}]]`.slice(0, 1000), permissoesAltas: "Mail.ReadWrite", consentimentoAdmin: false },
    };
    expect((await coletar([login("l1", min(0), "BR"), login("l2", min(40), "RU"), consentimento])).novas).toBe(1);
    const [t] = await naOrganizacao<{ n: number }>(dona, org, null, "SELECT pg_column_size(detalhes) AS n FROM deteccao WHERE chave LIKE '%:consent-grande'");
    expect(t?.n).toBeLessThanOrEqual(4096);
  });

  it("o coletor não lê evidência nem triagem e não grava estado", async () => {
    await expect(naOrganizacao(coletor, org, null, "SELECT detalhes FROM deteccao")).rejects.toThrow(/permission denied/);
    await expect(naOrganizacao(coletor, org, null, "SELECT estado FROM deteccao")).rejects.toThrow(/permission denied/);
    await expect(naOrganizacao(coletor, org, null, "UPDATE deteccao SET estado = 'FALSO_POSITIVO'")).rejects.toThrow(/permission denied/);
    await expect(
      naOrganizacao(coletor, org, null, "INSERT INTO deteccao (organizacao_id, regra, chave, severidade, titulo, conector_id, ocorrida_em, estado) VALUES ($1, 'X_Y', 'k', 'ALTA', 't', $2, now(), 'FALSO_POSITIVO')", [org, conector]),
    ).rejects.toThrow(/permission denied/);
    await expect(naOrganizacao(coletor, org, null, "DELETE FROM deteccao")).rejects.toThrow(/permission denied/);
    // Nem em outra organização (a policy exige a organização do contexto).
    await expect(
      naOrganizacao(coletor, org, null, "INSERT INTO deteccao (organizacao_id, regra, chave, severidade, titulo, conector_id, ocorrida_em) VALUES ($1, 'X_Y', 'k', 'ALTA', 't', $2, now())", [orgB, conector]),
    ).rejects.toThrow();
  });
});

describe("leitura pela web (LGPD)", () => {
  it("evidência só para ADMIN ou leitor com acesso à timeline", async () => {
    expect(await naOrganizacao(app, org, leitor, "SELECT id FROM deteccao")).toHaveLength(0);
    expect((await naOrganizacao(app, org, leitorTimeline, "SELECT id FROM deteccao")).length).toBeGreaterThan(0);
    expect((await naOrganizacao(app, org, admin, "SELECT id FROM deteccao")).length).toBeGreaterThan(0);
  });

  it("a contagem do score vale para qualquer membro e não traz evidência", async () => {
    const r = await naOrganizacao<{ pessoa_id: string; severidade: string; n: string }>(app, org, leitor, "SELECT pessoa_id, severidade, n::text FROM deteccao_contagem_por_pessoa(now() - interval '30 days')");
    // Viagem impossível, rajada de MFA e o consentimento do teste de tamanho.
    expect(r).toEqual([{ pessoa_id: pessoaAna, severidade: "ALTA", n: "3" }]);
    const riscos = await comOrganizacao(ctx(leitor), (tx) => calcularRiscos(tx, [pessoaAna]));
    expect(riscos.get(pessoaAna)?.fatores.find((f) => f.rotulo === "Detecções")?.pontos).toBe(40);
  });

  it("a web não grava detecção nem lê o último login", async () => {
    await expect(
      naOrganizacao(app, org, admin, "INSERT INTO deteccao (organizacao_id, regra, chave, severidade, titulo, conector_id, ocorrida_em) VALUES ($1, 'X_Y', 'k', 'ALTA', 't', $2, now())", [org, conector]),
    ).rejects.toThrow(/permission denied/);
    await expect(naOrganizacao(app, org, admin, "SELECT * FROM deteccao_ultimo_login")).rejects.toThrow(/permission denied/);
    await expect(naOrganizacao(app, org, admin, "UPDATE deteccao SET severidade = 'BAIXA'")).rejects.toThrow(/permission denied/);
    await expect(naOrganizacao(app, org, admin, "DELETE FROM deteccao")).rejects.toThrow(/permission denied/);
  });
});

describe("triagem", () => {
  it("ADMIN marca em nome próprio e o banco carimba a data", async () => {
    const [d] = await naOrganizacao<{ id: string }>(app, org, admin, "SELECT id FROM deteccao WHERE regra = 'VIAGEM_IMPOSSIVEL'");
    const r = await naOrganizacao<{ estado: string; triada_em: Date | null }>(
      app, org, admin,
      "UPDATE deteccao SET estado = 'FALSO_POSITIVO', triada_por = $2, nota_triagem = 'VPN da empresa' WHERE id = $1 RETURNING estado, triada_em",
      [d?.id, admin],
    );
    expect(r[0]?.estado).toBe("FALSO_POSITIVO");
    expect(r[0]?.triada_em).toBeInstanceOf(Date);
    // Falso positivo sai do score.
    const c = await naOrganizacao<{ n: string }>(app, org, leitor, "SELECT coalesce(sum(n), 0)::text AS n FROM deteccao_contagem_por_pessoa(now() - interval '30 days')");
    expect(c[0]?.n).toBe("2");
  });

  it("recusa triagem em nome de outro, por leitor (mesmo com timeline) e de outra organização", async () => {
    const [d] = await naOrganizacao<{ id: string }>(app, org, admin, "SELECT id FROM deteccao WHERE regra = 'RAJADA_MFA'");
    await expect(naOrganizacao(app, org, admin, "UPDATE deteccao SET estado = 'RECONHECIDA', triada_por = $2 WHERE id = $1", [d?.id, leitorTimeline])).rejects.toThrow();
    const porLeitor = await naOrganizacao(app, org, leitorTimeline, "UPDATE deteccao SET estado = 'RECONHECIDA', triada_por = $2 WHERE id = $1 RETURNING id", [d?.id, leitorTimeline]);
    expect(porLeitor).toHaveLength(0);
    const deFora = await naOrganizacao(app, orgB, adminB, "UPDATE deteccao SET estado = 'RECONHECIDA', triada_por = $2 WHERE id = $1 RETURNING id", [d?.id, adminB]);
    expect(deFora).toHaveLength(0);
    await expect(naOrganizacao(app, org, admin, "UPDATE deteccao SET estado = 'APAGADA', triada_por = $2 WHERE id = $1", [d?.id, admin])).rejects.toThrow(/check/);
  });

  it("a ação DETECCAO_TRIADA é da web, não do coletor", async () => {
    await comOrganizacao(ctx(admin), (tx) => registrarAuditoria(tx, { organizacaoId: org, operadorId: admin, acao: "DETECCAO_TRIADA", alvoTipo: "deteccao", alvoId: randomUUID(), detalhes: { estado: "RECONHECIDA" } }));
    await expect(
      noColetor(ctx(admin), (tx) => registrarAuditoria(tx, { organizacaoId: org, operadorId: admin, acao: "DETECCAO_TRIADA", alvoTipo: "deteccao", alvoId: randomUUID(), detalhes: {} })),
    ).rejects.toThrow();
  });
});

describe("métricas para o GRCWeb", () => {
  it("contam pendência de triagem, detecções altas e pessoas em risco, sem identificar ninguém", async () => {
    const valor = async (codigo: string) => (await comOrganizacao(ctx(admin), (tx) => calcularMetricas(tx, org))).metricas.find((m) => m.codigo === codigo);
    expect((await valor("threats.detections_untriaged_24h"))?.valor).toBe(0);
    // A rajada continua aberta: detectada há 2 dias, passa a contar como pendente.
    await comoDonaSemRls(["deteccao"], (c) => c.query("UPDATE deteccao SET detectada_em = now() - interval '2 days' WHERE organizacao_id = $1 AND regra = 'RAJADA_MFA'", [org]));
    const pendente = await valor("threats.detections_untriaged_24h");
    // Indeterminada aqui porque o conector do teste nunca concluiu uma coleta pelo fluxo completo.
    expect(pendente).toMatchObject({ valor: 1, indeterminado: true });
    expect((await valor("threats.high_severity_detections_30d"))?.valor).toBe(2);
    const risco = await valor("identity.high_risk_people");
    expect(risco?.valor).toBe(0);
    expect(JSON.stringify(risco)).not.toContain(pessoaAna);
  });
});

describe("isolamento e retenção", () => {
  it("outra organização não vê nem conta as detecções", async () => {
    expect(await naOrganizacao(app, orgB, adminB, "SELECT id FROM deteccao")).toHaveLength(0);
    expect(await naOrganizacao(app, orgB, adminB, "SELECT * FROM deteccao_contagem_por_pessoa(now() - interval '30 days')")).toHaveLength(0);
    expect(await naOrganizacao(coletor, orgB, null, "SELECT id FROM deteccao")).toHaveLength(0);
  });

  it("o coletor só enxerga as detecções dos últimos 31 dias (o que a supressão precisa)", async () => {
    await comoDonaSemRls(["deteccao"], (c) => c.query("UPDATE deteccao SET ocorrida_em = now() - interval '40 days' WHERE organizacao_id = $1 AND regra = 'CONSENTIMENTO_PERMISSAO_ALTA'", [org]));
    expect(await naOrganizacao(coletor, org, null, "SELECT id FROM deteccao WHERE regra = 'CONSENTIMENTO_PERMISSAO_ALTA'")).toHaveLength(0);
    expect(await naOrganizacao(app, org, admin, "SELECT id FROM deteccao WHERE regra = 'CONSENTIMENTO_PERMISSAO_ALTA'")).toHaveLength(1);
  });

  it("a retenção da timeline também apaga detecções e o último login antigos", async () => {
    await dona.query("UPDATE organizacao SET retencao_eventos_dias = 7 WHERE id = $1", [org]);
    await comoDonaSemRls(["deteccao", "deteccao_ultimo_login"], async (c) => {
      await c.query("UPDATE deteccao SET ocorrida_em = now() - interval '10 days' WHERE organizacao_id = $1 AND regra = 'RAJADA_MFA'", [org]);
      await c.query("UPDATE deteccao_ultimo_login SET ocorrido_em = now() - interval '10 days' WHERE organizacao_id = $1", [org]);
    });
    // A retenção agendada do coletor (todas as organizações) passa pela função de cada organização.
    await coletor.query("SELECT evento_aplicar_retencao_todas()");
    const restantes = await naOrganizacao<{ regra: string }>(app, org, admin, "SELECT regra FROM deteccao ORDER BY regra");
    expect(restantes.map((r) => r.regra)).toEqual(["VIAGEM_IMPOSSIVEL"]);
    expect(await naOrganizacao(coletor, org, null, "SELECT conta_id FROM deteccao_ultimo_login")).toHaveLength(0);
  });
});

describe("detecções para os alertas", () => {
  it("o mesmo evento disparando duas regras devolve as duas detecções", async () => {
    const doBruno = (id: string, quando: Date, pais: string, resultado: "SUCESSO" | "FALHA" = "SUCESSO", codigo = 0): EventoColetado => ({
      ...login(id, quando, pais, resultado, codigo), atorIdExterno: "bruno-id", atorLogin: "bruno@demo.example",
    });
    // Login na Rússia, 10 senhas erradas e o sucesso no Brasil 12 minutos depois: o mesmo evento
    // fecha a força bruta e é viagem impossível (mesma chave nas duas regras).
    const falhas = Array.from({ length: 10 }, (_, i) => doBruno(`bf-${i}`, min(151 + i), "BR", "FALHA", 50126));
    const r = await coletar([doBruno("bf-ru", min(150), "RU"), ...falhas, doBruno("bf-ok", min(162), "BR")]);
    const regras = await naOrganizacao<{ regra: string }>(app, org, admin, "SELECT regra FROM deteccao WHERE chave LIKE '%:bf-ok' ORDER BY regra");
    expect(regras.map((x) => x.regra)).toEqual(["FORCA_BRUTA_SUCESSO", "VIAGEM_IMPOSSIVEL"]);
    expect(r.gravadas.map((g) => g.regra).sort()).toEqual(["FORCA_BRUTA_SUCESSO", "VIAGEM_IMPOSSIVEL"]);
  });
});
