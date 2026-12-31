/**
 * Rotas de API contra PostgreSQL real, com sessão simulada (issue #36).
 *
 * Cobre as rotas de escrita do painel e a exportação da timeline: papel (ADMIN e
 * LEITOR), outra organização, origem do pedido (CSRF), Sec-Fetch-Site, validação do
 * corpo, conflitos e o registro na trilha de auditoria.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { autorizarIdentificador } from "@/test/autorizacao";
import { comoColetor } from "@/test/papeis";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("redirect"); } }));
vi.mock("@/lib/auth", () => ({ opcoesAuth: {} }));

/** Sessão devolvida pelo getServerSession simulado; cada teste escolhe quem está logado. */
let sessaoAtual: { operador: Record<string, unknown> } | null = null;
vi.mock("next-auth", () => ({ getServerSession: async () => sessaoAtual }));

const ORIGEM = "http://localhost:3000";
process.env.NEXTAUTH_URL = ORIGEM;

const { comOrganizacao } = await import("@/lib/db/prisma");
const rotaConectores = await import("@/app/api/conectores/route");
const rotaConector = await import("@/app/api/conectores/[id]/route");
const rotaColetas = await import("@/app/api/conectores/[id]/coletas/route");
const rotaVinculo = await import("@/app/api/contas/[id]/vinculo/route");
const rotaRetencao = await import("@/app/api/organizacao/retencao/route");
const rotaAcessoTimeline = await import("@/app/api/membros/[id]/timeline/route");
const rotaTimeline = await import("@/app/api/pessoas/[id]/timeline/route");
const rotaTriagem = await import("@/app/api/deteccoes/[id]/triagem/route");
const rotaRevisoes = await import("@/app/api/revisoes/route");
const rotaDecisao = await import("@/app/api/revisoes/[id]/itens/[itemId]/route");
const rotaEncerrar = await import("@/app/api/revisoes/[id]/encerrar/route");
const rotaExportarRevisao = await import("@/app/api/revisoes/[id]/exportar/route");

const urlApp = process.env.DATABASE_URL;
const urlDona = process.env.DATABASE_URL_MIGRATE;
if (!urlApp || !urlDona) throw new Error("Defina DATABASE_URL e DATABASE_URL_MIGRATE para os testes de banco.");
const app = new Pool({ connectionString: urlApp, max: 2 });
const dona = new Pool({ connectionString: urlDona, max: 2 });

let org: string;
let orgB: string;
let admin: string;
let leitor: string;
let adminB: string;
let pessoa: string;
let conta: string;
let conectorBaseId: string;
let emailAna: string;

async function operador(nome: string): Promise<string> {
  return (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, $3) AS id", [randomUUID(), `${randomUUID().slice(0, 6)}@exemplo.test`, nome])).rows[0].id;
}

function logar(operadorId: string, organizacaoId: string, papel: "ADMIN" | "LEITOR") {
  sessaoAtual = { operador: { id: operadorId, mfaVerificado: true, organizacaoId, papel, nome: "Teste", email: "teste@exemplo.test" } };
}

function pedido(metodo: string, corpo?: unknown, cabecalhos: Record<string, string> = { origin: ORIGEM }): Request {
  return new Request(`${ORIGEM}/api/teste`, {
    method: metodo,
    headers: { "content-type": "application/json", ...cabecalhos },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

async function contarAuditoria(acao: string, organizacaoId = org): Promise<number> {
  return comOrganizacao({ organizacaoId, operadorId: admin }, (tx) => tx.registroAuditoria.count({ where: { acao } }));
}

beforeAll(async () => {
  const sufixo = randomUUID().slice(0, 8);
  org = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Rotas ${sufixo}`])).rows[0].id;
  orgB = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Rotas B ${sufixo}`])).rows[0].id;
  admin = await operador("Admin");
  leitor = await operador("Leitor");
  adminB = await operador("Admin B");
  await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN'), ($1, $3, 'LEITOR'), ($4, $5, 'ADMIN')", [org, admin, leitor, orgB, adminB]);

  // Uma pessoa com uma conta, para as rotas de vínculo e de timeline.
  const tenantBase = randomUUID();
  await autorizarIdentificador(dona, org, "MICROSOFT", tenantBase);
  const conectorBase = await comOrganizacao({ organizacaoId: org, operadorId: admin }, async (tx) =>
    (await tx.conector.create({ data: { organizacaoId: org, tipo: "MICROSOFT", nome: "Base", identificadorExterno: tenantBase } })).id,
  );
  emailAna = `ana-${sufixo}@exemplo.test`;
  // Pessoa e conta vêm da coleta: gravadas com a role do coletor (issue #52).
  [pessoa, conta] = await comoColetor(() => comOrganizacao({ organizacaoId: org, operadorId: admin }, async (tx) => {
    const c = { id: conectorBase };
    const p = await tx.pessoa.create({ data: { organizacaoId: org, nomeExibicao: "Ana Teste", emailPrincipal: `ana-${sufixo}@exemplo.test` } });
    const ct = await tx.conta.create({
      data: { organizacaoId: org, conectorId: c.id, idExterno: "u-ana", tipo: "USUARIO", login: `ana-${sufixo}@exemplo.test`, nomeExibicao: "Ana Teste", habilitada: true, pessoaId: p.id },
    });
    return [p.id, ct.id];
  }));
  conectorBaseId = conectorBase;
});

afterAll(async () => {
  await app.end();
  await dona.end();
});

beforeEach(() => {
  sessaoAtual = null;
});

describe("barreiras comuns às rotas de escrita", () => {
  it("sem sessão, com MFA pendente ou sem organização: 403", async () => {
    expect((await rotaRetencao.PATCH(pedido("PATCH", { dias: 30 }))).status).toBe(403);
    sessaoAtual = { operador: { id: admin, mfaVerificado: false, organizacaoId: org, papel: "ADMIN" } };
    expect((await rotaRetencao.PATCH(pedido("PATCH", { dias: 30 }))).status).toBe(403);
    sessaoAtual = { operador: { id: admin, mfaVerificado: true, organizacaoId: null, papel: null } };
    expect((await rotaRetencao.PATCH(pedido("PATCH", { dias: 30 }))).status).toBe(403);
  });

  it("origem ausente ou de outro site: 403 (CSRF), mesmo para ADMIN", async () => {
    logar(admin, org, "ADMIN");
    expect((await rotaRetencao.PATCH(pedido("PATCH", { dias: 30 }, {}))).status).toBe(403);
    expect((await rotaRetencao.PATCH(pedido("PATCH", { dias: 30 }, { origin: "https://atacante.example" }))).status).toBe(403);
  });

  it("LEITOR não altera nada", async () => {
    logar(leitor, org, "LEITOR");
    expect((await rotaRetencao.PATCH(pedido("PATCH", { dias: 30 }))).status).toBe(403);
    expect((await rotaConectores.POST(pedido("POST", { tipo: "MICROSOFT", nome: "X", tenantId: randomUUID() }))).status).toBe(403);
    expect((await rotaAcessoTimeline.PATCH(pedido("PATCH", { acesso: true }), ctx(leitor))).status).toBe(403);
    expect((await rotaVinculo.POST(pedido("POST", { pessoaId: null }), ctx(conta))).status).toBe(403);
  });

  it("JSON inválido e corpo grande demais", async () => {
    logar(admin, org, "ADMIN");
    const invalido = new Request(`${ORIGEM}/api/teste`, { method: "PATCH", headers: { origin: ORIGEM }, body: "{nao-e-json" });
    expect((await rotaRetencao.PATCH(invalido)).status).toBe(400);
    expect((await rotaRetencao.PATCH(pedido("PATCH", { dias: 30, lixo: "x".repeat(11_000) }))).status).toBe(413);
  });
});

describe("autorização de identificador externo (T38)", () => {
  it("sem autorização: 403 genérico e tentativa registrada na auditoria", async () => {
    logar(admin, org, "ADMIN");
    const antes = await contarAuditoria("CONECTOR_RECUSADO");
    const r = await rotaConectores.POST(pedido("POST", { tipo: "MICROSOFT", nome: "Não autorizado", tenantId: randomUUID() }));
    expect(r.status).toBe(403);
    expect(((await r.json()) as { erro: string }).erro).toMatch(/não está autorizada/);
    expect(await contarAuditoria("CONECTOR_RECUSADO")).toBe(antes + 1);
  });

  it("identificador autorizado para outra organização: mesma resposta, sem revelar que existe", async () => {
    const tenantId = randomUUID();
    await autorizarIdentificador(dona, org, "MICROSOFT", tenantId);
    logar(adminB, orgB, "ADMIN");
    const r = await rotaConectores.POST(pedido("POST", { tipo: "MICROSOFT", nome: "Tomar o tenant", tenantId }));
    expect(r.status).toBe(403);
    expect(((await r.json()) as { erro: string }).erro).toMatch(/não está autorizada/);
    // Depois que a organização dona cadastra, a outra continua recebendo 403 (nunca 409).
    logar(admin, org, "ADMIN");
    expect((await rotaConectores.POST(pedido("POST", { tipo: "MICROSOFT", nome: "Legítimo", tenantId }))).status).toBe(201);
    logar(adminB, orgB, "ADMIN");
    expect((await rotaConectores.POST(pedido("POST", { tipo: "MICROSOFT", nome: "De novo", tenantId: tenantId.toUpperCase() }))).status).toBe(403);
  });
});

describe("coleta agendada", () => {
  it("ADMIN agenda e volta para manual, com auditoria; LEITOR, outra organização e valor inválido são recusados", async () => {
    logar(admin, org, "ADMIN");
    const tenantId = randomUUID();
    await autorizarIdentificador(dona, org, "MICROSOFT", tenantId);
    const { id } = (await (await rotaConectores.POST(pedido("POST", { tipo: "MICROSOFT", nome: "Agendado", tenantId }))).json()) as { id: string };

    const r = await rotaConector.PATCH(pedido("PATCH", { agendamentoHoras: 6 }), ctx(id));
    expect(r.status).toBe(200);
    const salvo = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.conector.findUniqueOrThrow({ where: { id }, select: { agendamentoHoras: true, agendadoPor: true, agendadoEm: true } }));
    expect(salvo).toMatchObject({ agendamentoHoras: 6, agendadoPor: admin });
    expect(salvo.agendadoEm).toBeInstanceOf(Date);
    expect(await contarAuditoria("CONECTOR_AGENDAMENTO_ALTERADO")).toBeGreaterThanOrEqual(1);

    for (const corpo of [{ agendamentoHoras: 2 }, { agendamentoHoras: "24" }, { agendamentoHoras: 24, agendadoPor: leitor }, {}]) {
      expect((await rotaConector.PATCH(pedido("PATCH", corpo), ctx(id))).status).toBe(400);
    }
    logar(leitor, org, "LEITOR");
    expect((await rotaConector.PATCH(pedido("PATCH", { agendamentoHoras: 1 }), ctx(id))).status).toBe(403);
    logar(adminB, orgB, "ADMIN");
    expect((await rotaConector.PATCH(pedido("PATCH", { agendamentoHoras: 1 }), ctx(id))).status).toBe(404);

    logar(admin, org, "ADMIN");
    expect((await rotaConector.PATCH(pedido("PATCH", { agendamentoHoras: null }), ctx(id))).status).toBe(200);
    const manual = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.conector.findUniqueOrThrow({ where: { id }, select: { agendamentoHoras: true, agendadoPor: true, agendadoEm: true } }));
    expect(manual).toEqual({ agendamentoHoras: null, agendadoPor: null, agendadoEm: null });
  });
});

describe("conectores e coletas", () => {
  it("ADMIN cadastra conector Microsoft; duplicado dá 409; auditoria registra", async () => {
    logar(admin, org, "ADMIN");
    const tenantId = randomUUID();
    await autorizarIdentificador(dona, org, "MICROSOFT", tenantId);
    const r = await rotaConectores.POST(pedido("POST", { tipo: "MICROSOFT", nome: "Tenant lab", tenantId }));
    expect(r.status).toBe(201);
    expect((await rotaConectores.POST(pedido("POST", { tipo: "MICROSOFT", nome: "De novo", tenantId }))).status).toBe(409);
    expect(await contarAuditoria("CONECTOR_CRIADO")).toBeGreaterThanOrEqual(1);
  });

  it("valida GUID do tenant e domínio do administrador delegado do Google", async () => {
    logar(admin, org, "ADMIN");
    expect((await rotaConectores.POST(pedido("POST", { tipo: "MICROSOFT", nome: "X", tenantId: "nao-guid" }))).status).toBe(400);
    const outroDominio = await rotaConectores.POST(pedido("POST", { tipo: "GOOGLE", nome: "G", dominio: "empresa-demo.com.br", adminDelegado: "admin@outro.com.br" }));
    expect(outroDominio.status).toBe(400);
  });

  it("ADMIN cadastra conector Azure DevOps com organização e tenant; nome inválido dá 400", async () => {
    logar(admin, org, "ADMIN");
    const tenantId = randomUUID();
    const orgDevOps = `org-lab-${randomUUID().slice(0, 8)}`;
    await autorizarIdentificador(dona, org, "AZURE_DEVOPS", orgDevOps);
    // Tenant do DevOps ainda sem autorização MICROSOFT: recusado como qualquer identificador.
    expect((await rotaConectores.POST(pedido("POST", { tipo: "AZURE_DEVOPS", nome: "DevOps lab", organizacao: orgDevOps.toUpperCase(), tenantId }))).status).toBe(403);
    await autorizarIdentificador(dona, org, "MICROSOFT", tenantId);
    const r = await rotaConectores.POST(pedido("POST", { tipo: "AZURE_DEVOPS", nome: "DevOps lab", organizacao: orgDevOps.toUpperCase(), tenantId }));
    expect(r.status).toBe(201);
    const { id } = (await r.json()) as { id: string };
    const salvo = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.conector.findUnique({ where: { id }, select: { identificadorExterno: true, configuracao: true } }));
    expect(salvo).toEqual({ identificadorExterno: orgDevOps, configuracao: { tenantId } });
    for (const organizacao of ["dev.azure.com/org", "org/../x", ""]) {
      expect((await rotaConectores.POST(pedido("POST", { tipo: "AZURE_DEVOPS", nome: "X", organizacao, tenantId }))).status).toBe(400);
    }
    expect((await rotaConectores.POST(pedido("POST", { tipo: "AZURE_DEVOPS", nome: "X", organizacao: "outra", tenantId: "nao-guid" }))).status).toBe(400);
  });

  it("coleta: enfileira, recusa duplicada e não enxerga conector de outra organização", async () => {
    logar(admin, org, "ADMIN");
    const tenantId = randomUUID();
    await autorizarIdentificador(dona, org, "MICROSOFT", tenantId);
    const criado = await rotaConectores.POST(pedido("POST", { tipo: "MICROSOFT", nome: "Para coletar", tenantId }));
    const { id } = (await criado.json()) as { id: string };
    expect((await rotaColetas.POST(pedido("POST"), ctx(id))).status).toBe(201);
    expect((await rotaColetas.POST(pedido("POST"), ctx(id))).status).toBe(409);

    logar(adminB, orgB, "ADMIN");
    expect((await rotaColetas.POST(pedido("POST"), ctx(id))).status).toBe(404);
    expect((await rotaConector.DELETE(pedido("DELETE"), ctx(id))).status).toBe(404);
  });

  it("remoção: ADMIN remove o conector e os eventos dele; id inválido dá 404", async () => {
    logar(admin, org, "ADMIN");
    const tenantId = randomUUID();
    await autorizarIdentificador(dona, org, "MICROSOFT", tenantId);
    const criado = await rotaConectores.POST(pedido("POST", { tipo: "MICROSOFT", nome: "Para remover", tenantId }));
    const { id } = (await criado.json()) as { id: string };
    const quando = new Date();
    await comoColetor(() => comOrganizacao({ organizacaoId: org, operadorId: admin }, async (tx) => {
      await tx.$executeRaw`SELECT evento_garantir_particao(${quando}::timestamptz)`;
      await tx.evento.createMany({ data: [{ organizacaoId: org, conectorId: id, idExterno: "e1", ocorridoEm: quando, classeUid: 3002, atividade: "Login", resultado: "SUCESSO", fonte: "ENTRA_LOGIN" }] });
    }));
    expect((await rotaConector.DELETE(pedido("DELETE"), ctx("nao-uuid"))).status).toBe(404);
    expect((await rotaConector.DELETE(pedido("DELETE"), ctx(id))).status).toBe(200);
    expect((await dona.query("SELECT count(*)::int AS n FROM evento WHERE conector_id = $1", [id])).rows[0].n).toBe(0);
    expect(await contarAuditoria("CONECTOR_REMOVIDO")).toBeGreaterThanOrEqual(1);
  });
});

describe("privacidade e vínculos", () => {
  it("retenção: valida a faixa e grava na auditoria", async () => {
    logar(admin, org, "ADMIN");
    expect((await rotaRetencao.PATCH(pedido("PATCH", { dias: 3 }))).status).toBe(400);
    expect((await rotaRetencao.PATCH(pedido("PATCH", { dias: 90 }))).status).toBe(200);
    const dias = (await dona.query("SELECT retencao_eventos_dias FROM organizacao WHERE id = $1", [org])).rows[0].retencao_eventos_dias;
    expect(dias).toBe(90);
    expect(await contarAuditoria("RETENCAO_ALTERADA")).toBeGreaterThanOrEqual(1);
  });

  it("acesso à timeline: só para LEITOR da própria organização", async () => {
    logar(admin, org, "ADMIN");
    expect((await rotaAcessoTimeline.PATCH(pedido("PATCH", { acesso: true }), ctx(admin))).status).toBe(404);
    expect((await rotaAcessoTimeline.PATCH(pedido("PATCH", { acesso: true }), ctx(adminB))).status).toBe(404);
    expect((await rotaAcessoTimeline.PATCH(pedido("PATCH", { acesso: true }), ctx(leitor))).status).toBe(200);
    expect(await contarAuditoria("ACESSO_TIMELINE_ALTERADO")).toBeGreaterThanOrEqual(1);
    await rotaAcessoTimeline.PATCH(pedido("PATCH", { acesso: false }), ctx(leitor));
  });

  it("vínculo manual: fixa a conta na pessoa; pessoa inexistente dá 404", async () => {
    logar(admin, org, "ADMIN");
    expect((await rotaVinculo.POST(pedido("POST", { pessoaId: randomUUID() }), ctx(conta))).status).toBe(404);
    expect((await rotaVinculo.POST(pedido("POST", { pessoaId: pessoa }), ctx(conta))).status).toBe(200);
    const fixada = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.conta.findUnique({ where: { id: conta }, select: { pessoaFixada: true } }));
    expect(fixada?.pessoaFixada).toBe(true);

    logar(adminB, orgB, "ADMIN");
    expect((await rotaVinculo.POST(pedido("POST", { pessoaId: null }), ctx(conta))).status).toBe(404);
  });
});

describe("exportação da timeline", () => {
  const exportar = (id: string, site = "same-origin") =>
    rotaTimeline.GET(new Request(`${ORIGEM}/api/pessoas/${id}/timeline?formato=csv`, { headers: { "sec-fetch-site": site } }), ctx(id));

  it("recusa pedido de outro site ou sem Sec-Fetch-Site", async () => {
    logar(admin, org, "ADMIN");
    expect((await exportar(pessoa, "cross-site")).status).toBe(403);
    expect((await rotaTimeline.GET(new Request(`${ORIGEM}/api/pessoas/${pessoa}/timeline`), ctx(pessoa))).status).toBe(403);
  });

  it("LEITOR sem permissão: 403; com permissão concedida pelo ADMIN: exporta e audita", async () => {
    logar(leitor, org, "LEITOR");
    expect((await exportar(pessoa)).status).toBe(403);

    logar(admin, org, "ADMIN");
    await rotaAcessoTimeline.PATCH(pedido("PATCH", { acesso: true }), ctx(leitor));

    logar(leitor, org, "LEITOR");
    const antes = await contarAuditoria("EXPORTACAO_GERADA");
    const r = await exportar(pessoa);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/csv");
    expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="timeline-[0-9a-f]{8}\.csv"$/);
    expect(await contarAuditoria("EXPORTACAO_GERADA")).toBe(antes + 1);
  });

  it("pessoa de outra organização não existe para quem consulta", async () => {
    logar(adminB, orgB, "ADMIN");
    expect((await exportar(pessoa)).status).toBe(404);
  });
});

describe("filtros da timeline no banco (issue #34)", () => {
  const exportarJson = async (consulta: string) => {
    const r = await rotaTimeline.GET(new Request(`${ORIGEM}/api/pessoas/${pessoa}/timeline?${consulta}&formato=json`, { headers: { "sec-fetch-site": "same-origin" } }), ctx(pessoa));
    expect(r.status).toBe(200);
    return (await r.json()) as { ip: string | null; alvo: string | null; aplicativo: string | null; ocorridoEm: string }[];
  };

  beforeAll(async () => {
    const base = new Date("2026-12-20T12:00:00Z");
    const tenantOutro = randomUUID();
    await autorizarIdentificador(dona, org, "MICROSOFT", tenantOutro);
    const outroId = await comOrganizacao({ organizacaoId: org, operadorId: admin }, async (tx) =>
      (await tx.conector.create({ data: { organizacaoId: org, tipo: "MICROSOFT", nome: "Outro tenant", identificadorExterno: tenantOutro } })).id,
    );
    await comoColetor(() => comOrganizacao({ organizacaoId: org, operadorId: admin }, async (tx) => {
      const c = await tx.conta.findUniqueOrThrow({ where: { id: conta }, select: { conectorId: true, login: true } });
      await tx.$executeRaw`SELECT evento_garantir_particao(${base}::timestamptz)`;
      await tx.evento.createMany({
        data: [
          { organizacaoId: org, conectorId: c.conectorId, contaId: conta, idExterno: "f1", ocorridoEm: base, classeUid: 3002, atividade: "Login", resultado: "SUCESSO", fonte: "ENTRA_LOGIN", ip: "203.0.113.7", pais: "BR", aplicativo: "Office 365" },
          { organizacaoId: org, conectorId: c.conectorId, contaId: conta, idExterno: "f2", ocorridoEm: new Date(base.getTime() - 86_400_000), classeUid: 3002, atividade: "Login", resultado: "FALHA", fonte: "ENTRA_LOGIN", ip: "2001:db8::1", pais: "PT", aplicativo: "Azure Portal" },
          // Evento feito por outra conta, tendo a pessoa como alvo (ex.: alguém redefiniu a senha dela).
          { organizacaoId: org, conectorId: c.conectorId, contaId: null, idExterno: "f3", ocorridoEm: base, classeUid: 3001, atividade: "Reset user password", resultado: "SUCESSO", fonte: "ENTRA_AUDITORIA", alvo: c.login?.toLowerCase() ?? null, detalhes: { tipoAlvo: "User" } },
          // Grupo com nome igual ao e-mail dela: NÃO é sobre a pessoa.
          { organizacaoId: org, conectorId: c.conectorId, contaId: null, idExterno: "f4", ocorridoEm: base, classeUid: 3005, atividade: "Update group", resultado: "SUCESSO", fonte: "ENTRA_AUDITORIA", alvo: c.login?.toLowerCase() ?? null, detalhes: { tipoAlvo: "Group" } },
        ],
      });
      // Mesmo UPN em outro tenant da organização: também NÃO é sobre a pessoa.
      const outro = { id: outroId };
      await tx.evento.createMany({ data: [{ organizacaoId: org, conectorId: outro.id, contaId: null, idExterno: "f5", ocorridoEm: base, classeUid: 3001, atividade: "Update user", resultado: "SUCESSO", fonte: "ENTRA_AUDITORIA", alvo: c.login?.toLowerCase() ?? null, detalhes: { tipoAlvo: "User" } }] });
    }));
  });

  it("filtra por IP (inet, IPv4 e IPv6), país, aplicativo e período", async () => {
    logar(admin, org, "ADMIN");
    expect((await exportarJson("ip=203.0.113.7")).map((e) => e.ip)).toEqual(["203.0.113.7"]);
    expect((await exportarJson("ip=2001:db8::1")).length).toBe(1);
    expect((await exportarJson("pais=pt")).length).toBe(1);
    expect((await exportarJson("aplicativo=office")).map((e) => e.aplicativo)).toEqual(["Office 365"]);
    expect((await exportarJson("de=2026-12-19&ate=2026-12-19")).length).toBe(1);
  });

  it("alvo encontra só eventos sobre a pessoa (usuário, mesmo conector) e ambos junta tudo", async () => {
    logar(admin, org, "ADMIN");
    const alvo = await exportarJson("papel=alvo");
    expect(alvo.map((e) => e.alvo?.toLowerCase())).toEqual([expect.stringContaining("ana-")]);
    const ator = await exportarJson("papel=ator&fonte=ENTRA_LOGIN");
    expect(ator.length).toBe(2);
    const ambos = await exportarJson("papel=ambos&de=2026-12-19");
    expect(ambos.length).toBe(3);
  });

  it("filtros entram no registro de auditoria da exportação", async () => {
    logar(admin, org, "ADMIN");
    await exportarJson("ip=203.0.113.7&papel=ambos");
    const r = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) =>
      tx.registroAuditoria.findFirst({ where: { acao: "EXPORTACAO_GERADA" }, orderBy: { criadoEm: "desc" }, select: { detalhes: true } }),
    );
    expect(r?.detalhes).toMatchObject({ ip: "203.0.113.7", papel: "ambos" });
  });
});

describe("triagem de detecção (M12)", () => {
  async function novaDeteccao(): Promise<string> {
    const chave = randomUUID();
    await comoColetor(() =>
      comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) =>
        tx.deteccao.createMany({ data: [{ organizacaoId: org, regra: "RAJADA_MFA", chave, severidade: "ALTA", titulo: "Rajada de MFA negado", contaId: conta, conectorId: conectorBaseId, ocorridaEm: new Date(), detalhes: { ocorrencias: 5 } }] }),
      ),
    );
    return comOrganizacao({ organizacaoId: org, operadorId: admin }, async (tx) => (await tx.deteccao.findFirstOrThrow({ where: { chave }, select: { id: true } })).id);
  }

  it("ADMIN reconhece e marca falso positivo com nota; a trilha guarda só que houve nota", async () => {
    const id = await novaDeteccao();
    logar(admin, org, "ADMIN");
    const antes = await contarAuditoria("DETECCAO_TRIADA");
    expect((await rotaTriagem.POST(pedido("POST", { estado: "RECONHECIDA" }), ctx(id))).status).toBe(200);
    expect((await rotaTriagem.POST(pedido("POST", { estado: "FALSO_POSITIVO", nota: "VPN da empresa" }), ctx(id))).status).toBe(200);
    const d = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.deteccao.findUniqueOrThrow({ where: { id }, select: { estado: true, triadaPor: true, triadaEm: true, notaTriagem: true } }));
    expect(d).toMatchObject({ estado: "FALSO_POSITIVO", triadaPor: admin, notaTriagem: "VPN da empresa" });
    expect(d.triadaEm).toBeInstanceOf(Date);
    expect(await contarAuditoria("DETECCAO_TRIADA")).toBe(antes + 2);
    const ultimo = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) =>
      tx.registroAuditoria.findFirst({ where: { acao: "DETECCAO_TRIADA" }, orderBy: { seq: "desc" }, select: { detalhes: true } }),
    );
    expect(ultimo?.detalhes).toEqual({ regra: "RAJADA_MFA", de: "RECONHECIDA", para: "FALSO_POSITIVO", comNota: true });
  });

  it("LEITOR, outra organização, estado inválido, nota longa e origem de outro site são recusados", async () => {
    const id = await novaDeteccao();
    logar(leitor, org, "LEITOR");
    expect((await rotaTriagem.POST(pedido("POST", { estado: "RECONHECIDA" }), ctx(id))).status).toBe(403);
    logar(adminB, orgB, "ADMIN");
    expect((await rotaTriagem.POST(pedido("POST", { estado: "RECONHECIDA" }), ctx(id))).status).toBe(404);
    logar(admin, org, "ADMIN");
    expect((await rotaTriagem.POST(pedido("POST", { estado: "APAGADA" }), ctx(id))).status).toBe(400);
    expect((await rotaTriagem.POST(pedido("POST", { estado: "RECONHECIDA", nota: "x".repeat(501) }), ctx(id))).status).toBe(400);
    expect((await rotaTriagem.POST(pedido("POST", { estado: "RECONHECIDA" }, { origin: "https://atacante.example" }), ctx(id))).status).toBe(403);
    expect((await rotaTriagem.POST(pedido("POST", { estado: "RECONHECIDA" }), ctx("nao-e-uuid"))).status).toBe(404);
    const d = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.deteccao.findUniqueOrThrow({ where: { id }, select: { estado: true } }));
    expect(d.estado).toBe("ABERTA");
  });

  it("ADMIN rebaixado com a sessão ainda aberta é recusado sem erro interno e sem alterar nada", async () => {
    const id = await novaDeteccao();
    const rebaixado = await operador("Admin rebaixado");
    await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN')", [org, rebaixado]);
    await dona.query("UPDATE membro SET papel = 'LEITOR' WHERE organizacao_id = $1 AND operador_id = $2", [org, rebaixado]);
    logar(rebaixado, org, "ADMIN");
    // A RLS já não mostra a detecção a quem não é ADMIN nem tem timeline: 404 ou 403, nunca 500.
    expect([403, 404]).toContain((await rotaTriagem.POST(pedido("POST", { estado: "RECONHECIDA" }), ctx(id))).status);
    const d = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.deteccao.findUniqueOrThrow({ where: { id }, select: { estado: true } }));
    expect(d.estado).toBe("ABERTA");
  });
});

describe("revisão de acesso (M5)", () => {
  const ctxItem = (id: string, itemId: string) => ({ params: Promise.resolve({ id, itemId }) }) as never;

  it("abre, decide, exporta e encerra, com trilha; ninguém revisa o próprio acesso", async () => {
    // Operador cuja conta no tenant é a revisada (mesmo e-mail).
    const anaOperador = (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, 'Ana Operadora') AS id", [randomUUID(), emailAna])).rows[0].id as string;
    await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN')", [org, anaOperador]);

    logar(leitor, org, "LEITOR");
    expect((await rotaRevisoes.POST(pedido("POST", { nome: "Semestral", escopo: "CONECTOR", conectorId: conectorBaseId, prazoDias: 7 }))).status).toBe(403);
    logar(admin, org, "ADMIN");
    expect((await rotaRevisoes.POST(pedido("POST", { nome: "Semestral", escopo: "CONECTOR", prazoDias: 7 }))).status).toBe(400);
    expect((await rotaRevisoes.POST(pedido("POST", { nome: "Semestral", escopo: "CONECTOR", conectorId: conectorBaseId, prazoDias: 0 }))).status).toBe(400);
    const antes = await contarAuditoria("REVISAO_ABERTA");
    const aberta = await rotaRevisoes.POST(pedido("POST", { nome: "Semestral", escopo: "CONECTOR", conectorId: conectorBaseId, prazoDias: 7 }));
    expect(aberta.status).toBe(201);
    const { id, itens } = (await aberta.json()) as { id: string; itens: number };
    expect(itens).toBeGreaterThanOrEqual(1);
    expect(await contarAuditoria("REVISAO_ABERTA")).toBe(antes + 1);
    const itemAna = await comOrganizacao({ organizacaoId: org, operadorId: admin }, async (tx) => (await tx.revisaoItem.findFirstOrThrow({ where: { revisaoId: id, contaLogin: emailAna }, select: { id: true } })).id);

    logar(anaOperador, org, "ADMIN");
    const propria = await rotaDecisao.POST(pedido("POST", { decisao: "MANTER" }), ctxItem(id, itemAna));
    expect(propria.status).toBe(403);
    expect(((await propria.json()) as { erro: string }).erro).toMatch(/Ninguém revisa o próprio acesso/);

    logar(admin, org, "ADMIN");
    expect((await rotaDecisao.POST(pedido("POST", { decisao: "REVOGAR" }), ctxItem(id, itemAna))).status).toBe(400);
    expect((await rotaDecisao.POST(pedido("POST", { decisao: "REVOGAR", justificativa: "=HYPERLINK(\"https://x.example\") saiu" }), ctxItem(id, itemAna))).status).toBe(200);
    logar(adminB, orgB, "ADMIN");
    expect((await rotaDecisao.POST(pedido("POST", { decisao: "MANTER" }), ctxItem(id, itemAna))).status).toBe(404);

    // Exportação: auditor (LEITOR) baixa; sem Sec-Fetch-Site do próprio site, recusa; fórmula vira texto.
    logar(leitor, org, "LEITOR");
    const pedidoGet = (cab: Record<string, string>) => new Request(`${ORIGEM}/api/revisoes/${id}/exportar`, { headers: cab });
    expect((await rotaExportarRevisao.GET(pedidoGet({}), ctx(id))).status).toBe(403);
    const csv = await rotaExportarRevisao.GET(pedidoGet({ "sec-fetch-site": "same-origin" }), ctx(id));
    expect(csv.status).toBe(200);
    const texto = await csv.text();
    expect(texto).toContain(emailAna);
    expect(texto).toContain("'=HYPERLINK");
    expect(texto).not.toMatch(/,=HYPERLINK/);

    logar(admin, org, "ADMIN");
    const encerrar = await rotaEncerrar.POST(pedido("POST"), ctx(id));
    expect(encerrar.status).toBe(200);
    expect((await rotaEncerrar.POST(pedido("POST"), ctx(id))).status).toBe(409);
    expect((await rotaDecisao.POST(pedido("POST", { decisao: "MANTER" }), ctxItem(id, itemAna))).status).toBe(409);
    const ultimo = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) =>
      tx.registroAuditoria.findFirst({ where: { acao: "REVISAO_DECIDIDA" }, orderBy: { seq: "desc" }, select: { detalhes: true } }),
    );
    expect(ultimo?.detalhes).toMatchObject({ revisaoId: id, de: "PENDENTE", para: "REVOGAR", comJustificativa: true });
    expect((ultimo?.detalhes as { justificativaSha256: string }).justificativaSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await contarAuditoria("REVISAO_ENCERRADA")).toBeGreaterThanOrEqual(1);

    // Métricas: a revogação conta como não aplicada até a coleta mostrar a conta desabilitada.
    const { indicadoresRevisao } = await import("@/lib/revisao/consulta");
    const antesColeta = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => indicadoresRevisao(tx));
    expect(antesColeta.naoAplicadas).toBe(1);
    expect(antesColeta.ultimaConcluidaEm).toBeInstanceOf(Date);
    await comoColetor(() => comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.conta.update({ where: { id: conta }, data: { habilitada: false } })));
    const depoisColeta = await comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => indicadoresRevisao(tx));
    expect(depoisColeta.naoAplicadas).toBe(0);
    await comoColetor(() => comOrganizacao({ organizacaoId: org, operadorId: admin }, (tx) => tx.conta.update({ where: { id: conta }, data: { habilitada: true } })));
  });
});
