/**
 * Ponte com o GRCWeb (M9) contra PostgreSQL real: tokens de API (criação, RLS, hash invisível,
 * revogação, validade, criador rebaixado), rotas de gestão e a API de métricas.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { autorizarIdentificador } from "@/test/autorizacao";
import { comoColetor } from "@/test/papeis";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("redirect"); } }));
vi.mock("@/lib/auth", () => ({ opcoesAuth: {} }));
let sessaoAtual: { operador: Record<string, unknown> } | null = null;
vi.mock("next-auth", () => ({ getServerSession: async () => sessaoAtual }));

const ORIGEM = "http://localhost:3000";
process.env.NEXTAUTH_URL = ORIGEM;

const { comOrganizacao } = await import("@/lib/db/prisma");
const rotaTokens = await import("@/app/api/organizacao/tokens/route");
const rotaToken = await import("@/app/api/organizacao/tokens/[id]/route");
const rotaMetricas = await import("@/app/api/v1/metricas/route");
const rotaCatalogo = await import("@/app/api/v1/metricas/catalogo/route");
const rotaRevisoes = await import("@/app/api/v1/revisoes/route");
const { hashRevisao } = await import("@/lib/revisao/api");
const { hashMetrica } = await import("@/lib/metricas/calcular");
const { zerar } = await import("@/lib/rate-limit");
const { CATALOGO } = await import("@/lib/metricas/catalogo");

const urlApp = process.env.DATABASE_URL;
const urlDona = process.env.DATABASE_URL_MIGRATE;
if (!urlApp || !urlDona) throw new Error("Defina DATABASE_URL e DATABASE_URL_MIGRATE para os testes de banco.");
const app = new Pool({ connectionString: urlApp, max: 2 });
const dona = new Pool({ connectionString: urlDona, max: 2 });

let org: string;
let orgB: string;
let admin: string;
let outroAdmin: string;
let leitor: string;

async function operador(nome: string): Promise<string> {
  return (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, $3) AS id", [randomUUID(), `${randomUUID().slice(0, 6)}@exemplo.test`, nome])).rows[0].id;
}

function logar(operadorId: string, organizacaoId: string, papel: "ADMIN" | "LEITOR") {
  sessaoAtual = { operador: { id: operadorId, mfaVerificado: true, organizacaoId, papel, nome: "Teste", email: "teste@exemplo.test" } };
}

function pedido(metodo: string, corpo?: unknown): Request {
  return new Request(`${ORIGEM}/api/teste`, { method: metodo, headers: { "content-type": "application/json", origin: ORIGEM }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const api = (token?: string, caminho = "/api/v1/metricas") => new Request(`${ORIGEM}${caminho}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

async function criarToken(operadorId = admin, organizacaoId = org, validadeDias = 90): Promise<{ id: string; token: string; prefixo: string }> {
  logar(operadorId, organizacaoId, "ADMIN");
  zerar(`token-api:${operadorId}`); // o limite de criação (10 por hora) é coberto à parte
  const r = await rotaTokens.POST(pedido("POST", { nome: "GRCWeb", validadeDias }));
  expect(r.status).toBe(201);
  return (await r.json()) as { id: string; token: string; prefixo: string };
}

async function naOrganizacao<T>(operadorId: string, organizacaoId: string, sql: string, parametros: unknown[] = []): Promise<T[]> {
  const c = await app.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.org_id', $1, true), set_config('app.operador_id', $2, true)", [organizacaoId, operadorId]);
    const r = (await c.query(sql, parametros)).rows as T[];
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  const sufixo = randomUUID().slice(0, 8);
  org = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Métricas ${sufixo}`])).rows[0].id;
  orgB = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Métricas B ${sufixo}`])).rows[0].id;
  admin = await operador("Admin");
  outroAdmin = await operador("Outro admin");
  leitor = await operador("Leitor");
  await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN'), ($1, $3, 'ADMIN'), ($1, $4, 'LEITOR'), ($5, $3, 'ADMIN')", [org, admin, outroAdmin, leitor, orgB]);

  // Ambiente mínimo: um conector coletado agora, contas com e sem MFA, uma privilegiada e constatações.
  const tenant = randomUUID();
  await autorizarIdentificador(dona, org, "MICROSOFT", tenant);
  const conectorId = await comOrganizacao({ organizacaoId: org, operadorId: admin }, async (tx) =>
    (await tx.conector.create({ data: { organizacaoId: org, tipo: "MICROSOFT", nome: "Tenant demo", identificadorExterno: tenant } })).id,
  );
  // Contas, papéis, constatações e a última coleta vêm do coletor: gravados com a role dele (issue #52).
  await comoColetor(() => comOrganizacao({ organizacaoId: org, operadorId: admin }, async (tx) => {
    const c = { id: conectorId };
    await tx.conector.update({ where: { id: conectorId }, data: { ultimaColetaEm: new Date() } });
    const base = { organizacaoId: org, conectorId: c.id, tipo: "USUARIO", habilitada: true };
    const adm = await tx.conta.create({ data: { ...base, idExterno: "adm", mfaRegistrado: false } });
    await tx.conta.create({ data: { ...base, idExterno: "a", mfaRegistrado: true } });
    await tx.conta.create({ data: { ...base, idExterno: "b", mfaRegistrado: true } });
    await tx.conta.create({ data: { ...base, idExterno: "c", mfaRegistrado: null } });
    await tx.conta.create({ data: { ...base, idExterno: "d", mfaRegistrado: false, habilitada: false } });
    await tx.papelAtribuido.create({ data: { organizacaoId: org, contaId: adm.id, papelIdExterno: "ga", papelNome: "Global Administrator", atribuicao: "ATIVA", privilegiado: true } });
    await tx.constatacao.create({ data: { organizacaoId: org, regra: "ADMIN_SEM_MFA", chave: adm.id, severidade: "CRITICA", titulo: "Administrador sem MFA" } });
    await tx.constatacao.create({ data: { organizacaoId: org, regra: "CONTA_ORFA", chave: "x", severidade: "ALTA", titulo: "Conta órfã" } });
    await tx.constatacao.create({ data: { organizacaoId: org, regra: "CONTA_ORFA", chave: "y", severidade: "ALTA", titulo: "Conta órfã", resolvidaEm: new Date() } });
  }));
});

afterAll(async () => {
  await app.end();
  await dona.end();
});

beforeEach(() => {
  sessaoAtual = null;
});

describe("tokens de API no banco", () => {
  it("a aplicação não lê o hash, e só ADMIN da organização vê os tokens", async () => {
    const t = await criarToken();
    await expect(naOrganizacao(admin, org, "SELECT hash FROM token_api WHERE id = $1", [t.id])).rejects.toMatchObject({ code: "42501" });
    expect(await naOrganizacao(admin, org, "SELECT prefixo FROM token_api WHERE id = $1", [t.id])).toEqual([{ prefixo: t.prefixo }]);
    expect(await naOrganizacao(leitor, org, "SELECT prefixo FROM token_api WHERE id = $1", [t.id])).toEqual([]);
    expect(await naOrganizacao(outroAdmin, orgB, "SELECT prefixo FROM token_api WHERE id = $1", [t.id])).toEqual([]);
  });

  it("insere só em nome próprio, sendo ADMIN, com validade de até 366 dias", async () => {
    const inserir = (op: string, criadoPor: string, dias: number) =>
      naOrganizacao(op, org, "INSERT INTO token_api (organizacao_id, nome, prefixo, hash, criado_por, expira_em) VALUES ($1, 'x', $2, decode(md5(random()::text) || md5(random()::text), 'hex'), $3, now() + make_interval(days => $4))", [
        org,
        `gwm_${randomUUID().replace(/-/g, "").slice(0, 8)}`,
        criadoPor,
        dias,
      ]);
    await expect(inserir(leitor, leitor, 30)).rejects.toMatchObject({ code: "42501" });
    await expect(inserir(admin, outroAdmin, 30)).rejects.toMatchObject({ code: "42501" });
    await expect(inserir(admin, admin, 400)).rejects.toMatchObject({ code: "23514" });
  });

  it("revogação é definitiva, em nome próprio, e nada mais muda", async () => {
    const t = await criarToken();
    await expect(naOrganizacao(admin, org, "UPDATE token_api SET revogado_em = now(), revogado_por = $2 WHERE id = $1", [t.id, outroAdmin])).rejects.toMatchObject({ code: "GW403" });
    await expect(naOrganizacao(admin, org, "UPDATE token_api SET expira_em = now() + interval '300 days' WHERE id = $1", [t.id])).rejects.toMatchObject({ code: "42501" });
    logar(admin, org, "ADMIN");
    expect((await rotaToken.DELETE(pedido("DELETE"), ctx(t.id))).status).toBe(200);
    await expect(naOrganizacao(admin, org, "UPDATE token_api SET revogado_em = NULL, revogado_por = NULL WHERE id = $1", [t.id])).rejects.toMatchObject({ code: "GW403" });
    expect((await rotaToken.DELETE(pedido("DELETE"), ctx(t.id))).status).toBe(404);
    expect((await rotaMetricas.GET(api(t.token))).status).toBe(401);
  });
});

describe("rotas de gestão de tokens", () => {
  it("LEITOR não cria nem revoga; ADMIN de outra organização não revoga", async () => {
    logar(leitor, org, "LEITOR");
    expect((await rotaTokens.POST(pedido("POST", { nome: "x", validadeDias: 30 }))).status).toBe(403);
    const t = await criarToken();
    logar(outroAdmin, orgB, "ADMIN");
    expect((await rotaToken.DELETE(pedido("DELETE"), ctx(t.id))).status).toBe(404);
    expect((await rotaMetricas.GET(api(t.token))).status).toBe(200);
  });

  it("valida o corpo (validade fora da lista, campo extra) e audita a criação", async () => {
    logar(admin, org, "ADMIN");
    expect((await rotaTokens.POST(pedido("POST", { nome: "x", validadeDias: 3650 }))).status).toBe(400);
    expect((await rotaTokens.POST(pedido("POST", { nome: "x", validadeDias: 30, organizacaoId: orgB }))).status).toBe(400);
    const t = await criarToken();
    const audit = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.registroAuditoria.findFirst({ where: { acao: "TOKEN_API_CRIADO", alvoId: t.id } }));
    expect(audit?.detalhes).toMatchObject({ prefixo: t.prefixo });
    // O token nunca entra na trilha.
    expect(JSON.stringify(audit?.detalhes)).not.toContain(t.token.slice(13));
  });
});

describe("API de métricas", () => {
  it("sem token, token malformado ou inexistente: 401 genérico", async () => {
    expect((await rotaMetricas.GET(api())).status).toBe(401);
    expect((await rotaMetricas.GET(api("abc"))).status).toBe(401);
    const falso = `gwm_AAAAAAAA_${"A".repeat(43)}`;
    const r = await rotaMetricas.GET(api(falso));
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ erro: "Token inválido." });
    expect((await rotaCatalogo.GET(api())).status).toBe(401);
  });

  it("devolve o catálogo inteiro, com os valores da organização do token, sem dados de pessoas, e audita", async () => {
    const t = await criarToken();
    const r = await rotaMetricas.GET(api(t.token));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const corpo = (await r.json()) as { organizacaoId: string; versaoCatalogo: string; metricas: { codigo: string; valor: number; indeterminado: boolean; detalhe: Record<string, unknown>; hash: string }[] };
    expect(corpo.organizacaoId).toBe(org);
    expect(corpo.metricas.map((m) => m.codigo)).toEqual(CATALOGO.map((m) => m.codigo));
    const valor = (codigo: string) => corpo.metricas.find((m) => m.codigo === codigo);
    expect(valor("identity.admins_without_mfa")?.valor).toBe(1);
    expect(valor("identity.orphan_accounts")?.valor).toBe(1);
    expect(valor("identity.privileged_accounts")?.valor).toBe(1);
    // 2 com MFA, 1 sem (a desabilitada não conta), 1 desconhecida: 2/3, arredondado para baixo.
    expect(valor("identity.mfa_coverage")).toMatchObject({ valor: 66.66, detalhe: { comMfa: 2, semMfa: 1, desconhecidas: 1 } });
    expect(valor("posture.critical_findings")?.valor).toBe(1);
    expect(valor("platform.collection_coverage")?.valor).toBe(100);
    expect(valor("platform.audit_chain_integrity")?.valor).toBe(1);
    expect(corpo.metricas.find((m) => m.codigo === "identity.admins_without_mfa")).toMatchObject({ indeterminado: false });
    // Hash confere com o conteúdo.
    const m = corpo.metricas[0] as Parameters<typeof hashMetrica>[0] & { hash: string };
    const { hash, ...resto } = m;
    expect(hashMetrica(resto)).toBe(hash);
    expect(JSON.stringify(corpo)).not.toMatch(/@exemplo\.test|Global Administrator/);

    const audit = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.registroAuditoria.findFirst({ where: { acao: "METRICAS_CONSULTADAS", alvoId: t.id }, orderBy: { seq: "desc" } }));
    expect(audit).toMatchObject({ operadorId: null, detalhes: { token: t.prefixo } });
  });

  it("token de outra organização só enxerga a própria", async () => {
    const t = await criarToken(outroAdmin, orgB);
    const corpo = (await (await rotaMetricas.GET(api(t.token))).json()) as { organizacaoId: string; metricas: { codigo: string; valor: number; indeterminado: boolean }[] };
    expect(corpo.organizacaoId).toBe(orgB);
    // Organização sem nenhuma coleta: zero constatações não é evidência, a métrica sai indeterminada.
    expect(corpo.metricas.find((m) => m.codigo === "identity.admins_without_mfa")).toMatchObject({ valor: 0, indeterminado: true });
  });

  it("vencido: para de valer", async () => {
    const vencido = await criarToken();
    await dona.query("UPDATE token_api SET criado_em = now() - interval '2 days', expira_em = now() - interval '1 second' WHERE id = $1", [vencido.id]);
    expect((await rotaMetricas.GET(api(vencido.token))).status).toBe(401);
  });

  it("criador rebaixado ou removido: o banco revoga o token de vez (não revive se ele voltar como ADMIN)", async () => {
    const doOutro = await criarToken(outroAdmin);
    expect((await rotaMetricas.GET(api(doOutro.token))).status).toBe(200);
    await dona.query("UPDATE membro SET papel = 'LEITOR' WHERE organizacao_id = $1 AND operador_id = $2", [org, outroAdmin]);
    await dona.query("UPDATE membro SET papel = 'ADMIN' WHERE organizacao_id = $1 AND operador_id = $2", [org, outroAdmin]);
    expect((await rotaMetricas.GET(api(doOutro.token))).status).toBe(401);
    const [linha] = await naOrganizacao<{ revogado_em: Date | null }>(admin, org, "SELECT revogado_em FROM token_api WHERE id = $1", [doOutro.id]);
    expect(linha?.revogado_em).toBeTruthy();

    const temporario = await operador("Temporário");
    await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN')", [org, temporario]);
    const t = await criarToken(temporario);
    await dona.query("DELETE FROM membro WHERE organizacao_id = $1 AND operador_id = $2", [org, temporario]);
    expect((await rotaMetricas.GET(api(t.token))).status).toBe(401);
    // Trocar o operador da linha de membro também revoga (não dá para "esconder" o criador e trazê-lo de volta).
    const outro = await operador("Outro");
    await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN')", [org, temporario]);
    const t2 = await criarToken(temporario);
    await dona.query("UPDATE membro SET operador_id = $3 WHERE organizacao_id = $1 AND operador_id = $2", [org, temporario, outro]);
    await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN')", [org, temporario]);
    expect((await rotaMetricas.GET(api(t2.token))).status).toBe(401);
    // A lista de tokens continua legível com o criador fora da organização (criador invisível pela RLS).
    const lista = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.tokenApi.findMany({ where: { id: t.id }, select: { id: true, criador: { select: { nome: true } } } }));
    expect(lista).toHaveLength(1);
  });

  it("limite por token resolvido: outro token da mesma organização não é afetado", async () => {
    const a = await criarToken();
    const b = await criarToken();
    let ultimo = 200;
    for (let i = 0; i < 31; i++) ultimo = (await rotaMetricas.GET(api(a.token))).status;
    expect(ultimo).toBe(429);
    expect((await rotaMetricas.GET(api(b.token))).status).toBe(200);
  });

  it("último uso gravado no máximo uma vez por minuto", async () => {
    const t = await criarToken();
    await rotaMetricas.GET(api(t.token));
    const [primeiro] = await naOrganizacao<{ u: Date }>(admin, org, "SELECT ultimo_uso_em AS u FROM token_api WHERE id = $1", [t.id]);
    await rotaMetricas.GET(api(t.token));
    const [segundo] = await naOrganizacao<{ u: Date }>(admin, org, "SELECT ultimo_uso_em AS u FROM token_api WHERE id = $1", [t.id]);
    expect(primeiro?.u).toBeTruthy();
    expect(segundo?.u.getTime()).toBe(primeiro?.u.getTime());
  });
});

describe("API de revisões de acesso (ponte com o GRCWeb)", () => {
  it("sem token: 401; com token: só revisões encerradas, só agregados, hash conferível, e audita", async () => {
    expect((await rotaRevisoes.GET(api(undefined, "/api/v1/revisoes"))).status).toBe(401);
    // Revisão aberta pelo admin, decidida por outro admin e encerrada.
    const [{ id } = { id: "" }] = await naOrganizacao<{ id: string }>(admin, org, "SELECT revisao_abrir('Semestral de admins', 'PRIVILEGIADAS', NULL, now() + interval '7 days') AS id");
    const aberta = await naOrganizacao<{ id: string }>(admin, org, "SELECT revisao_abrir('Ainda aberta', 'PRIVILEGIADAS', NULL, now() + interval '7 days') AS id");
    expect(aberta).toHaveLength(1);
    await naOrganizacao(outroAdmin, org, "UPDATE revisao_item SET decisao = 'REVOGAR', justificativa = 'Saiu da equipe de identidade', decidida_por = $2 WHERE revisao_id = $1", [id, outroAdmin]);
    await naOrganizacao(outroAdmin, org, "SELECT revisao_encerrar($1)", [id]);

    const t = await criarToken();
    const r = await rotaRevisoes.GET(api(t.token, "/api/v1/revisoes"));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const corpo = (await r.json()) as { versao: string; revisoes: (Parameters<typeof hashRevisao>[0] & { hash: string })[] };
    expect(corpo.revisoes.map((x) => x.id)).toEqual([id]);
    const [rev] = corpo.revisoes;
    expect(rev).toMatchObject({ escopo: "PRIVILEGIADAS", itens: 1, manter: 0, revogar: 1, semDecisao: 0, revogacoes: { aplicadas: 0, pendentes: 1, indeterminadas: 0 } });
    const { hash, ...resto } = rev!;
    expect(hashRevisao(resto)).toBe(hash);
    expect(JSON.stringify(corpo)).not.toMatch(/Saiu da equipe|Global Administrator|@exemplo\.test|"adm"/);
    const audit = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.registroAuditoria.findFirst({ where: { acao: "METRICAS_CONSULTADAS", alvoId: t.id }, orderBy: { seq: "desc" } }));
    expect(audit).toMatchObject({ operadorId: null, detalhes: { token: t.prefixo, recurso: "revisoes", revisoes: 1 } });

    // Outra organização não vê.
    const tB = await criarToken(outroAdmin, orgB);
    const corpoB = (await (await rotaRevisoes.GET(api(tB.token, "/api/v1/revisoes"))).json()) as { revisoes: unknown[] };
    expect(corpoB.revisoes).toEqual([]);
  });
});
