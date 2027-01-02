/**
 * Fase 1a contra PostgreSQL real: coleta de ponta a ponta (com APIs falsas e a
 * política somente leitura de verdade), unificação de pessoas entre Microsoft e
 * Google, postura, timeline com acesso restrito, isolamento, fila e retenção.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { autorizarIdentificador } from "@/test/autorizacao";
import { comoColetor, poolColetor } from "@/test/papeis";
import { Pool } from "pg";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { montarCorpo, type AlertaParaEnvio } from "@/lib/alertas/montar";
import type { Canal } from "@/lib/alertas/config";
import type { Enviar } from "@/lib/alertas/canais";

vi.mock("server-only", () => ({}));

const { comOrganizacao, reivindicarColeta } = await import("@/lib/db/prisma");
const { persistirSnapshot } = await import("./persistir");
const { unificarPessoas } = await import("./unificar");
const { recalcularPostura } = await import("@/lib/postura/avaliar");
const { coletarMicrosoft } = await import("@/lib/coleta/microsoft/coletor");
const { criarClienteGraph } = await import("@/lib/coleta/microsoft/graph");
const { coletarGoogle, criarClienteGoogle } = await import("@/lib/coleta/google/coletor");
const { criarFetchSomenteLeitura } = await import("@/lib/coleta/http-somente-leitura");
const { executarColeta } = await import("@/lib/coleta/executar");
const { AGORA, criarFetchFalso, rotasGoogle, rotasMicrosoft, TENANT } = await import("@/test/graph-falso");

const urlApp = process.env.DATABASE_URL;
const urlDona = process.env.DATABASE_URL_MIGRATE;
if (!urlApp || !urlDona) throw new Error("Defina DATABASE_URL e DATABASE_URL_MIGRATE para os testes de banco.");

const app = new Pool({ connectionString: urlApp, max: 4 });
const dona = new Pool({ connectionString: urlDona, max: 2 });
// Coleta, unificação, postura, fila e retenção rodam no processo coletor, com a role dele (issue #52).
const coletor = poolColetor(2);
const noColetor: typeof comOrganizacao = (ctx, fn, opcoes) => comoColetor(() => comOrganizacao(ctx, fn, opcoes));
const executarNoColetor: typeof executarColeta = (...args) => comoColetor(() => executarColeta(...args));

let org: string;
let orgB: string;
let admin: string;
let leitor: string;
let adminB: string;
let conectorMs: string;
let conectorGoogle: string;

const ctxAdmin = () => ({ organizacaoId: org, operadorId: admin });
const ctxLeitor = () => ({ organizacaoId: org, operadorId: leitor });

async function operador(nome: string): Promise<string> {
  return (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, $3) AS id", [randomUUID(), `${randomUUID().slice(0, 6)}@exemplo.test`, nome])).rows[0].id;
}

async function snapshotMicrosoft(rotas = rotasMicrosoft) {
  const { fetchFalso } = criarFetchFalso(rotas);
  const graph = criarClienteGraph({ token: async () => "t", fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
  return coletarMicrosoft(graph, { eventosDesde: new Date(AGORA.getTime() - 7 * 86_400_000) });
}

async function snapshotGoogle() {
  const { fetchFalso } = criarFetchFalso(rotasGoogle);
  const cliente = criarClienteGoogle({ token: async () => "t", fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
  return coletarGoogle(cliente, { eventosDesde: new Date(AGORA.getTime() - 7 * 86_400_000), clienteDispositivos: () => cliente });
}

beforeAll(async () => {
  const sufixo = randomUUID().slice(0, 8);
  org = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Empresa Demo ${sufixo}`])).rows[0].id;
  orgB = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Outra ${sufixo}`])).rows[0].id;
  admin = await operador("Admin");
  leitor = await operador("Leitor");
  adminB = await operador("Admin B");
  await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN'), ($1, $3, 'LEITOR'), ($4, $5, 'ADMIN')", [org, admin, leitor, orgB, adminB]);

  // Identificadores fixos (TENANT, "empresa-demo") exigem banco recriado a cada execução (o CI recria).
  await autorizarIdentificador(dona, org, "MICROSOFT", TENANT);
  await autorizarIdentificador(dona, org, "GOOGLE", `empresa-demo-${sufixo}.com.br`);
  await autorizarIdentificador(dona, org, "AZURE_DEVOPS", "empresa-demo");
  [conectorMs, conectorGoogle] = await comOrganizacao(ctxAdmin(), async (tx) => {
    const ms = await tx.conector.create({ data: { organizacaoId: org, tipo: "MICROSOFT", nome: "Tenant demo", identificadorExterno: TENANT } });
    const gg = await tx.conector.create({
      data: { organizacaoId: org, tipo: "GOOGLE", nome: "Workspace demo", identificadorExterno: `empresa-demo-${sufixo}.com.br`, configuracao: { adminDelegado: `admin@empresa-demo-${sufixo}.com.br` } },
    });
    return [ms.id, gg.id];
  });

  const ms = await snapshotMicrosoft();
  const gg = await snapshotGoogle();
  await noColetor(
    ctxAdmin(),
    async (tx) => {
      await persistirSnapshot(tx, org, conectorMs, ms, AGORA);
      await persistirSnapshot(tx, org, conectorGoogle, gg, AGORA);
      await unificarPessoas(tx, org);
      await recalcularPostura(tx, org, AGORA);
    },
    { timeoutMs: 60_000 },
  );
});

afterAll(async () => {
  await app.end();
  await coletor.end();
  await dona.end();
});

describe("Identity 360", () => {
  it("une as contas da mesma pessoa entre Entra e Google", async () => {
    const ana = await comOrganizacao(ctxAdmin(), (tx) =>
      tx.pessoa.findFirst({ where: { emailPrincipal: "ana.souza@empresa-demo.com.br" }, include: { contas: { include: { conector: true } } } }),
    );
    expect(ana?.matricula).toBe("1001");
    expect(ana?.contas.map((c) => c.conector.tipo).sort()).toEqual(["GOOGLE", "MICROSOFT"]);
    expect(ana?.situacao).toBe("ATIVA");
  });

  it("grava roles, grupos e licenças ligados às contas", async () => {
    const r = await comOrganizacao(ctxAdmin(), async (tx) => ({
      globais: await tx.papelAtribuido.count({ where: { privilegiado: true, conta: { conectorId: conectorMs } } }),
      membrosTi: await tx.contaGrupo.count({ where: { grupo: { idExterno: "g-ti", conectorId: conectorMs } } }),
      licencas: await tx.licenca.count({ where: { conta: { conectorId: conectorMs } } }),
    }));
    expect(r).toEqual({ globais: 2, membrosTi: 2, licencas: 3 });
  });

  it("aponta admin sem MFA nas duas fontes e a conta órfã (desabilitada no Entra, ativa no Google)", async () => {
    const abertas = await comOrganizacao(ctxAdmin(), (tx) =>
      tx.constatacao.findMany({ where: { resolvidaEm: null }, include: { conta: { select: { idExterno: true } } } }),
    );
    const mapa = abertas.map((k) => `${k.regra}:${k.conta?.idExterno ?? k.chave}:${k.severidade}`);
    expect(mapa).toContain("ADMIN_SEM_MFA:u-bruno:CRITICA");
    expect(mapa).toContain("ADMIN_SEM_MFA:g-elisa:CRITICA");
    expect(mapa).toContain("CONTA_ORFA:g-diego:ALTA");
    expect(mapa).toContain("CONTA_INATIVA:u-carla:MEDIA");
    expect(mapa).toContain("CONVIDADO_ANTIGO:u-guest:MEDIA");
    expect(mapa).toContain("LICENCA_EM_CONTA_DESABILITADA:u-diego:BAIXA");
    // Dois Global Admins: dentro da faixa recomendada.
    expect(mapa.some((m) => m.startsWith("GLOBAL_ADMIN"))).toBe(false);
  });

  it("nova coleta sem a conta marca como removida, resolve a constatação e não duplica eventos", async () => {
    const usuarios = (rotasMicrosoft["GET graph.microsoft.com/v1.0/users"] as { corpo: { value: { id: string }[] } }).corpo.value;
    const semCarla = { ...rotasMicrosoft, "GET graph.microsoft.com/v1.0/users": { corpo: { value: usuarios.filter((u) => u.id !== "u-carla") } } };
    const ms = await snapshotMicrosoft(semCarla);
    const depois = new Date(AGORA.getTime() + 3_600_000);
    const resumo = await noColetor(ctxAdmin(), async (tx) => {
      const r = await persistirSnapshot(tx, org, conectorMs, ms, depois);
      await unificarPessoas(tx, org);
      await recalcularPostura(tx, org, depois);
      return r;
    }, { timeoutMs: 60_000 });
    expect(resumo.contasRemovidas).toBe(1);
    expect(resumo.eventosNovos).toBe(0);

    const carla = await comOrganizacao(ctxAdmin(), async (tx) => ({
      conta: await tx.conta.findFirst({ where: { idExterno: "u-carla" } }),
      inatividade: await tx.constatacao.findFirst({ where: { regra: "CONTA_INATIVA", conta: { idExterno: "u-carla" } } }),
    }));
    expect(carla.conta?.removidaEm).not.toBeNull();
    expect(carla.inatividade?.resolvidaEm).not.toBeNull();
  });

  it("postura de configuração do Microsoft (SCuBA): aponta, preserva a constatação sem permissão e resolve quando corrigido", async () => {
    const abertas = async () =>
      (await comOrganizacao(ctxAdmin(), (tx) => tx.constatacao.findMany({ where: { conectorId: conectorMs, regra: { startsWith: "M365_" }, resolvidaEm: null }, select: { regra: true } }))).map((k) => k.regra).sort();
    // Tenant fictício: MFA para todos e bloqueio de legado ativos; força resistente só em modo relatório.
    expect(await abertas()).toEqual([
      "M365_ADMIN_SEM_FORCA_RESISTENTE", "M365_CODIGO_DISPOSITIVO", "M365_METODOS_FRACOS", "M365_MFA_RESISTENTE_NAO_EXIGIDO", "M365_MIGRACAO_METODOS",
      "M365_RISCO_NAO_BLOQUEADO", "M365_SEM_FLUXO_CONSENTIMENTO", "M365_SENHA_EXPIRA", "M365_TODOS_CONVIDAM", "M365_USUARIOS_CONSENTEM", "M365_USUARIOS_REGISTRAM_APPS",
    ]);
    const coletarE = async (rotas: typeof rotasMicrosoft, horas: number) => {
      const ms = await snapshotMicrosoft(rotas);
      const quando = new Date(AGORA.getTime() + horas * 3_600_000);
      await noColetor(ctxAdmin(), async (tx) => {
        await persistirSnapshot(tx, org, conectorMs, ms, quando);
        await recalcularPostura(tx, org, quando);
      }, { timeoutMs: 60_000 });
      return ms;
    };
    // Permissão retirada: a parte fica nula, vira aviso, e a constatação NÃO é dada como resolvida.
    const semPermissao = await coletarE({ ...rotasMicrosoft, "GET graph.microsoft.com/v1.0/policies/authenticationMethodsPolicy": { status: 403 } }, 2);
    expect(semPermissao.avisos.join(" ")).toMatch(/métodos de autenticação/);
    expect(await abertas()).toContain("M365_METODOS_FRACOS");
    const retrato = await comOrganizacao(ctxAdmin(), (tx) => tx.configuracaoTenant.findUnique({ where: { organizacaoId_conectorId: { organizacaoId: org, conectorId: conectorMs } } }));
    expect((retrato?.dados as { metodos: unknown }).metodos).toBeNull();
    // Corrigido na fonte (SMS desligado, migração concluída): as duas somem e ficam como resolvidas.
    await coletarE({
      ...rotasMicrosoft,
      "GET graph.microsoft.com/v1.0/policies/authenticationMethodsPolicy": { corpo: { policyMigrationState: "migrationComplete", authenticationMethodConfigurations: [{ id: "Fido2", state: "enabled" }, { id: "Sms", state: "disabled" }] } },
    }, 3);
    const depois = await abertas();
    expect(depois).not.toContain("M365_METODOS_FRACOS");
    expect(depois).not.toContain("M365_MIGRACAO_METODOS");
  });
});

describe("timeline (LGPD)", () => {
  it("cria a partição do mês e liga o evento à conta", async () => {
    const nome = `evento_${AGORA.getUTCFullYear()}_${String(AGORA.getUTCMonth() + 1).padStart(2, "0")}`;
    expect((await dona.query("SELECT to_regclass($1) AS t", [`public.${nome}`])).rows[0].t).not.toBeNull();
    const evento = await comOrganizacao(ctxAdmin(), (tx) => tx.evento.findFirst({ where: { idExterno: "s2" } }));
    expect(evento?.contaId).not.toBeNull();
    expect(evento?.resultado).toBe("FALHA");
  });

  it("LEITOR sem permissão não lê a timeline; com permissão, lê", async () => {
    expect(await comOrganizacao(ctxLeitor(), (tx) => tx.evento.count())).toBe(0);
    expect(await comOrganizacao(ctxAdmin(), (tx) => tx.evento.count())).toBeGreaterThan(0);
    await dona.query("UPDATE membro SET acesso_timeline = true WHERE organizacao_id = $1 AND operador_id = $2", [org, leitor]);
    expect(await comOrganizacao(ctxLeitor(), (tx) => tx.evento.count())).toBeGreaterThan(0);
    await dona.query("UPDATE membro SET acesso_timeline = false WHERE organizacao_id = $1 AND operador_id = $2", [org, leitor]);
  });

  it("LEITOR não concede a si mesmo acesso à timeline nem muda a retenção", async () => {
    await comOrganizacao(ctxLeitor(), (tx) => tx.membro.updateMany({ where: { operadorId: leitor }, data: { acessoTimeline: true } }));
    expect((await dona.query("SELECT acesso_timeline FROM membro WHERE organizacao_id = $1 AND operador_id = $2", [org, leitor])).rows[0].acesso_timeline).toBe(false);
    await comOrganizacao(ctxLeitor(), (tx) => tx.organizacao.updateMany({ where: { id: org }, data: { retencaoEventosDias: 3650 } }));
    expect((await dona.query("SELECT retencao_eventos_dias FROM organizacao WHERE id = $1", [org])).rows[0].retencao_eventos_dias).toBe(180);
  });

  it("retenção apaga só eventos antigos da própria organização", async () => {
    const antigo = new Date(Date.now() - 400 * 86_400_000);
    await noColetor(ctxAdmin(), async (tx) => {
      await tx.$executeRaw`SELECT evento_garantir_particao(${antigo}::timestamptz)`;
      await tx.evento.createMany({ data: [{ organizacaoId: org, conectorId: conectorMs, idExterno: "antigo", ocorridoEm: antigo, classeUid: 3002, atividade: "Login", resultado: "SUCESSO", fonte: "ENTRA_LOGIN" }] });
    });
    const apagados = await noColetor(ctxAdmin(), async (tx) => (await tx.$queryRaw<{ n: bigint }[]>`SELECT evento_aplicar_retencao() AS n`)[0]?.n);
    expect(Number(apagados)).toBe(1);
    expect(await comOrganizacao(ctxAdmin(), (tx) => tx.evento.count({ where: { idExterno: "antigo" } }))).toBe(0);
  });

  it("recusa partição com data absurda", async () => {
    await expect(noColetor(ctxAdmin(), (tx) => tx.$executeRaw`SELECT evento_garantir_particao(${new Date("1900-01-01")}::timestamptz)`)).rejects.toThrow();
  });
});

describe("isolamento entre organizações", () => {
  it("outra organização não enxerga contas, grupos, eventos nem constatações", async () => {
    const vistas = await comOrganizacao({ organizacaoId: orgB, operadorId: adminB }, async (tx) => ({
      contas: await tx.conta.count(),
      grupos: await tx.grupo.count(),
      eventos: await tx.evento.count(),
      constatacoes: await tx.constatacao.count(),
      papeis: await tx.papelAtribuido.count(),
      aplicativos: await tx.aplicativo.count(),
      credenciais: await tx.credencialAplicativo.count(),
      dispositivos: await tx.dispositivo.count(),
      vinculos: await tx.dispositivoConta.count(),
      configuracoes: await tx.configuracaoTenant.count(),
    }));
    expect(vistas).toEqual({ contas: 0, grupos: 0, eventos: 0, constatacoes: 0, papeis: 0, aplicativos: 0, credenciais: 0, dispositivos: 0, vinculos: 0, configuracoes: 0 });
    expect(await comOrganizacao(ctxAdmin(), (tx) => tx.configuracaoTenant.count())).toBeGreaterThan(0);
    // A web só lê o retrato: não altera nem apaga.
    await expect(app.query("UPDATE configuracao_tenant SET dados = '{}'::jsonb")).rejects.toThrow();
  });

  it("não grava dado apontando para outra organização", async () => {
    await expect(
      noColetor({ organizacaoId: orgB, operadorId: adminB }, (tx) =>
        tx.grupo.create({ data: { organizacaoId: org, conectorId: conectorMs, idExterno: "invasor", nome: "x", tipo: "OUTRO" } }),
      ),
    ).rejects.toThrow();
  });
});

describe("fila de coleta e execução", () => {
  async function drenarAte(coletaId: string) {
    for (let i = 0; i < 50; i++) {
      const c = await comoColetor(() => reivindicarColeta());
      if (!c) return null;
      if (c.coletaId === coletaId) return c;
    }
    return null;
  }

  it("entrega a coleta uma vez só e aceita uma pendente por conector", async () => {
    const id = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.coleta.create({ data: { organizacaoId: org, conectorId: conectorMs, solicitadaPor: admin } })).id);
    await expect(comOrganizacao(ctxAdmin(), (tx) => tx.coleta.create({ data: { organizacaoId: org, conectorId: conectorMs, solicitadaPor: admin } }))).rejects.toThrow();
    const pega = await drenarAte(id);
    expect(pega).toMatchObject({ organizacaoId: org, conectorId: conectorMs, operadorId: admin });
    const estado = await comOrganizacao(ctxAdmin(), (tx) => tx.coleta.findUnique({ where: { id } }));
    expect(estado?.estado).toBe("EXECUTANDO");
    await noColetor(ctxAdmin(), (tx) => tx.coleta.update({ where: { id }, data: { estado: "CONCLUIDA" } }));
  });

  it("executa a coleta do Google de ponta a ponta e registra a auditoria", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    process.env.GW_GOOGLE_SA_EMAIL = "governorweb@projeto-demo.iam.gserviceaccount.com";
    process.env.GW_GOOGLE_SA_KEY_PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const coletaId = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.coleta.create({ data: { organizacaoId: org, conectorId: conectorGoogle, solicitadaPor: admin } })).id);

    const pega = await drenarAte(coletaId);
    expect(pega).not.toBeNull();
    const { fetchFalso, chamadas } = criarFetchFalso(rotasGoogle);
    const resultado = await executarNoColetor(pega!, { fetchImpl: criarFetchSomenteLeitura(fetchFalso), agora: () => new Date() });
    expect(resultado).toBe("CONCLUIDA");
    // Três tokens: identidade, devices e políticas (escopos separados, para a falta de um não derrubar os outros).
    expect(chamadas.filter((c) => c.metodo === "POST").map((c) => new URL(c.url).host)).toEqual(["oauth2.googleapis.com", "oauth2.googleapis.com", "oauth2.googleapis.com"]);
    // M7: a Policy API é lida só com GET e o retrato vira constatações SCuBA do conector.
    expect(chamadas.filter((c) => new URL(c.url).host === "cloudidentity.googleapis.com").every((c) => c.metodo === "GET")).toBe(true);

    const r = await comOrganizacao(ctxAdmin(), async (tx) => ({
      coleta: await tx.coleta.findUnique({ where: { id: coletaId } }),
      conector: await tx.conector.findUnique({ where: { id: conectorGoogle } }),
      auditoria: await tx.registroAuditoria.findFirst({ where: { acao: "COLETA_CONCLUIDA", alvoId: conectorGoogle } }),
    }));
    expect(r.coleta?.estado).toBe("CONCLUIDA");
    expect(r.coleta?.resumo).toMatchObject({ contas: 3, dispositivos: 2 });
    const postura = await comOrganizacao(ctxAdmin(), async (tx) => ({
      retrato: await tx.configuracaoTenant.findUnique({ where: { organizacaoId_conectorId: { organizacaoId: org, conectorId: conectorGoogle } } }),
      regras: (await tx.constatacao.findMany({ where: { conectorId: conectorGoogle, resolvidaEm: null, regra: { startsWith: "GWS_" } }, select: { regra: true } })).map((k) => k.regra).sort(),
    }));
    expect(postura.retrato?.fonte).toBe("GOOGLE");
    // Tipos fora da lista (gmail.mail_delegation) não são guardados.
    expect(JSON.stringify(postura.retrato?.dados)).not.toContain("mail_delegation");
    expect(postura.regras).toEqual(["GWS_2SV_SEM_CHAVE", "GWS_CONFIAR_DISPOSITIVO", "GWS_RECUPERACAO_SUPER_ADMIN", "GWS_SENHA_FRACA", "GWS_SESSAO_LONGA"]);
    expect(r.conector?.estado).toBe("ATIVO");
    expect(r.auditoria).not.toBeNull();
  });

  it("segunda coleta registra o drift (MFA removido), enfileira o alerta e entrega sem dado pessoal", async () => {
    const coletaId = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.coleta.create({ data: { organizacaoId: org, conectorId: conectorGoogle, solicitadaPor: admin } })).id);
    const pega = await drenarAte(coletaId);
    expect(pega).not.toBeNull();
    // Mesma fonte da coleta anterior, mas o Diego saiu da verificação em duas etapas.
    const rotaUsuarios = rotasGoogle["GET admin.googleapis.com/admin/directory/v1/users"] as { corpo: { users: Record<string, unknown>[] } };
    const rotas = {
      ...rotasGoogle,
      "GET admin.googleapis.com/admin/directory/v1/users": { ...rotaUsuarios, corpo: { ...rotaUsuarios.corpo, users: rotaUsuarios.corpo.users.map((u) => (u.id === "g-diego" ? { ...u, isEnrolledIn2Sv: false } : u)) } },
    };
    const { fetchFalso } = criarFetchFalso(rotas);
    const enviados: { corpo: string; id: string }[] = [];
    const urlPublica = "https://painel.exemplo.test";
    // Dois canais: o webhook (a partir de ALTA) recebe; o e-mail só a partir de CRÍTICA, então não.
    const canalEmail = { canal: "EMAIL" as const, host: "smtp.exemplo.test", porta: 587, semTls: false, usuario: null, senha: null, de: "gw@exemplo.test", para: ["soc@exemplo.test"], severidadeMinima: "CRITICA" as const };
    const alertas = {
      config: { severidadeMinima: "ALTA" as const, urlPublica, canais: [{ canal: "WEBHOOK" as const, url: new URL("https://alertas.exemplo.test/hook"), segredo: null, severidadeMinima: "ALTA" as const }, canalEmail] },
      enviadores: new Map<Canal, Enviar>([
        ["WEBHOOK", async (alerta: AlertaParaEnvio) => {
          enviados.push({ corpo: montarCorpo(alerta, urlPublica), id: alerta.id });
          return { ok: true, erro: null };
        }],
        ["EMAIL", async () => ({ ok: false, erro: "não deveria ser chamado" })],
      ]),
    };
    expect(await executarNoColetor(pega!, { fetchImpl: criarFetchSomenteLeitura(fetchFalso), agora: () => new Date(), alertas })).toBe("CONCLUIDA");

    const r = await comOrganizacao(ctxAdmin(), async (tx) => ({
      mudancas: await tx.mudanca.findMany({ where: { coletaId }, select: { id: true, tipo: true, severidade: true, conta: { select: { login: true } } } }),
      alertas: await tx.alertaSaida.findMany({ where: { origem: "MUDANCA" }, select: { canal: true, referenciaId: true, categoria: true, estado: true, tentativas: true } }),
      coleta: await tx.coleta.findUnique({ where: { id: coletaId }, select: { resumo: true } }),
    }));
    expect(r.mudancas.map((m) => [m.tipo, m.severidade, m.conta?.login])).toEqual([["MFA_REMOVIDO", "ALTA", "diego.rocha@empresa-demo.com.br"]]);
    expect(r.alertas).toEqual([{ canal: "WEBHOOK", referenciaId: r.mudancas[0]?.id, categoria: "MFA_REMOVIDO", estado: "ENVIADO", tentativas: 1 }]);
    expect(r.coleta?.resumo).toMatchObject({ mudancas: 1, alertasEnfileirados: 1 });
    expect(enviados).toHaveLength(1);
    expect(enviados[0]?.corpo).toContain('"categoria":"MFA_REMOVIDO"');
    expect(enviados[0]?.corpo).not.toMatch(/diego|empresa-demo/i);
  });

  it("roles do Google sem leitura (403) ficam como estavam e não viram mudança, nem na volta", async () => {
    const coletar = async (rotas: typeof rotasGoogle) => {
      const coletaId = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.coleta.create({ data: { organizacaoId: org, conectorId: conectorGoogle, solicitadaPor: admin } })).id);
      const pega = await drenarAte(coletaId);
      const { fetchFalso } = criarFetchFalso(rotas);
      expect(await executarNoColetor(pega!, { fetchImpl: criarFetchSomenteLeitura(fetchFalso), agora: () => new Date() })).toBe("CONCLUIDA");
      return comOrganizacao(ctxAdmin(), async (tx) => ({
        mudancas: await tx.mudanca.findMany({ where: { coletaId }, select: { tipo: true } }),
        papeis: await tx.papelAtribuido.findMany({ where: { conta: { conectorId: conectorGoogle } }, select: { papelIdExterno: true, conta: { select: { idExterno: true } } } }),
      }));
    };
    const sem = await coletar({ ...rotasGoogle, "GET admin.googleapis.com/admin/directory/v1/customer/my_customer/roleassignments": { status: 403, corpo: { error: { code: 403 } } } });
    expect(sem.mudancas.filter((m) => m.tipo.startsWith("PRIVILEGIO"))).toEqual([]);
    expect(sem.papeis.filter((p) => p.conta.idExterno === "g-elisa").map((p) => p.papelIdExterno)).toEqual(["1"]);
    const volta = await coletar(rotasGoogle);
    expect(volta.mudancas.filter((m) => m.tipo.startsWith("PRIVILEGIO"))).toEqual([]);
  });

  it("Policy API negada: constatações de configuração do Google continuam abertas e o retrato fica como não lido", async () => {
    const abertas = async () =>
      (await comOrganizacao(ctxAdmin(), (tx) => tx.constatacao.findMany({ where: { conectorId: conectorGoogle, regra: { startsWith: "GWS_" }, resolvidaEm: null }, select: { regra: true } }))).map((k) => k.regra).sort();
    const antes = await abertas();
    expect(antes.length).toBeGreaterThan(0);
    const coletaId = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.coleta.create({ data: { organizacaoId: org, conectorId: conectorGoogle, solicitadaPor: admin } })).id);
    const pega = await drenarAte(coletaId);
    const { fetchFalso } = criarFetchFalso({ ...rotasGoogle, "GET cloudidentity.googleapis.com/v1/policies": { status: 403, corpo: { error: { code: 403, status: "PERMISSION_DENIED" } } } });
    expect(await executarNoColetor(pega!, { fetchImpl: criarFetchSomenteLeitura(fetchFalso), agora: () => new Date() })).toBe("CONCLUIDA");
    expect(await abertas()).toEqual(antes);
    const retrato = await comOrganizacao(ctxAdmin(), (tx) => tx.configuracaoTenant.findUnique({ where: { organizacaoId_conectorId: { organizacaoId: org, conectorId: conectorGoogle } } }));
    expect(retrato?.dados).toEqual({ fonte: "GOOGLE", politicas: null });
  });

  it("falha de token vira FALHOU com mensagem segura e conector em ERRO", async () => {
    const coletaId = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.coleta.create({ data: { organizacaoId: org, conectorId: conectorGoogle, solicitadaPor: admin } })).id);
    const { fetchFalso } = criarFetchFalso({ "POST oauth2.googleapis.com/token": { status: 401, corpo: { error: "unauthorized_client", error_description: "detalhe interno do provedor" } } });
    const pega = await drenarAte(coletaId);
    const resultado = await executarNoColetor(pega!, { fetchImpl: criarFetchSomenteLeitura(fetchFalso), agora: () => new Date() });
    expect(resultado).toBe("FALHOU");
    const r = await comOrganizacao(ctxAdmin(), async (tx) => ({
      coleta: await tx.coleta.findUnique({ where: { id: coletaId } }),
      conector: await tx.conector.findUnique({ where: { id: conectorGoogle } }),
    }));
    expect(r.coleta?.erro).toMatch(/delegação em todo o domínio/);
    expect(r.coleta?.erro).not.toMatch(/detalhe interno/);
    expect(r.conector?.estado).toBe("ERRO");
  });
});

describe("correções da revisão de segurança", () => {
  async function eventoAntigo(conectorId: string, idExterno: string) {
    const antigo = new Date(Date.now() - 400 * 86_400_000);
    await noColetor(ctxAdmin(), async (tx) => {
      await tx.$executeRaw`SELECT evento_garantir_particao(${antigo}::timestamptz)`;
      await tx.evento.createMany({ data: [{ organizacaoId: org, conectorId, idExterno, ocorridoEm: antigo, classeUid: 3002, atividade: "Login", resultado: "SUCESSO", fonte: "ENTRA_LOGIN" }] });
    });
  }

  it("retenção funciona mesmo no contexto de um LEITOR sem acesso à timeline", async () => {
    await eventoAntigo(conectorMs, "antigo-leitor");
    const n = await noColetor(ctxLeitor(), async (tx) => (await tx.$queryRaw<{ n: bigint }[]>`SELECT evento_aplicar_retencao() AS n`)[0]?.n);
    expect(Number(n)).toBe(1);
  });

  it("retenção geral passa por todas as organizações e restaura o contexto", async () => {
    await eventoAntigo(conectorMs, "antigo-geral");
    const r = await noColetor(ctxAdmin(), async (tx) => {
      const [ret] = await tx.$queryRaw<{ n: bigint }[]>`SELECT evento_aplicar_retencao_todas() AS n`;
      const [ctx] = await tx.$queryRaw<{ org: string }[]>`SELECT current_setting('app.org_id', true) AS org`;
      return { n: Number(ret?.n ?? 0n), atual: ctx?.org };
    });
    expect(r.n).toBeGreaterThanOrEqual(1);
    expect(r.atual).toBe(org);
    // Sem contexto (como o coletor chama): também funciona.
    const semContexto = await coletor.query("SELECT evento_aplicar_retencao_todas() AS n");
    expect(Number(semContexto.rows[0].n)).toBeGreaterThanOrEqual(0);
  });

  it("contagem de logins legados não depende da permissão de timeline", async () => {
    const recente = new Date();
    await noColetor(ctxAdmin(), async (tx) => {
      const conta = await tx.conta.findFirstOrThrow({ where: { conectorId: conectorMs, idExterno: "u-ana" } });
      await tx.$executeRaw`SELECT evento_garantir_particao(${recente}::timestamptz)`;
      await tx.evento.createMany({ data: [{ organizacaoId: org, conectorId: conectorMs, contaId: conta.id, idExterno: "legado-1", ocorridoEm: recente, classeUid: 3002, atividade: "Login", resultado: "SUCESSO", fonte: "ENTRA_LOGIN", detalhes: { clienteUsado: "IMAP4" } }] });
    });
    const contar = (ctx: { organizacaoId: string; operadorId: string }) =>
      noColetor(ctx, (tx) => tx.$queryRaw<{ n: bigint }[]>`SELECT n FROM evento_contar_logins_legados(ARRAY['IMAP4']::text[], ${new Date(Date.now() - 86_400_000)})`);
    const comoLeitor = await contar(ctxLeitor());
    expect(comoLeitor.map((l) => Number(l.n))).toEqual((await contar(ctxAdmin())).map((l) => Number(l.n)));
    expect(Number(comoLeitor[0]?.n)).toBe(1);
    expect((await contar({ organizacaoId: orgB, operadorId: adminB })).length).toBe(0);
  });

  it("remoção de conector apaga os eventos dele; LEITOR e outra organização não conseguem", async () => {
    const tenantTemp = randomUUID();
    await autorizarIdentificador(dona, org, "MICROSOFT", tenantTemp);
    const temp = await comOrganizacao(ctxAdmin(), async (tx) => {
      const c = await tx.conector.create({ data: { organizacaoId: org, tipo: "MICROSOFT", nome: "Temporário", identificadorExterno: tenantTemp } });
      return c.id;
    });
    await eventoAntigo(temp, "do-temporario");
    await expect(comOrganizacao(ctxLeitor(), (tx) => tx.$queryRaw`SELECT evento_apagar_do_conector(${temp}::uuid)`)).rejects.toThrow();
    const deFora = await comOrganizacao({ organizacaoId: orgB, operadorId: adminB }, async (tx) => (await tx.$queryRaw<{ n: bigint }[]>`SELECT evento_apagar_do_conector(${temp}::uuid) AS n`)[0]?.n);
    expect(Number(deFora)).toBe(0);
    await comOrganizacao(ctxAdmin(), async (tx) => {
      await tx.$queryRaw`SELECT evento_apagar_do_conector(${temp}::uuid)`;
      await tx.conector.delete({ where: { id: temp } });
    });
    expect((await dona.query("SELECT count(*)::int AS n FROM evento WHERE conector_id = $1", [temp])).rows[0].n).toBe(0);
    // A aplicação continua sem DELETE direto em evento.
    await expect(comOrganizacao(ctxAdmin(), (tx) => tx.$executeRaw`DELETE FROM evento WHERE conector_id = ${conectorMs}::uuid`)).rejects.toThrow();
  });

  it("coleta reassumida por outro processo não grava por cima", async () => {
    const coletaId = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.coleta.create({ data: { organizacaoId: org, conectorId: conectorGoogle, solicitadaPor: admin } })).id);
    let pega = null;
    for (let i = 0; i < 50 && !pega; i++) {
      const c = await comoColetor(() => reivindicarColeta());
      if (!c) break;
      if (c.coletaId === coletaId) pega = c;
    }
    expect(pega).not.toBeNull();
    const { fetchFalso } = criarFetchFalso(rotasGoogle);
    const antiga = { ...pega!, tentativa: pega!.tentativa - 1 };
    expect(await executarNoColetor(antiga, { fetchImpl: criarFetchSomenteLeitura(fetchFalso), agora: () => new Date() })).toBe("FALHOU");
    const estado = await comOrganizacao(ctxAdmin(), (tx) => tx.coleta.findUnique({ where: { id: coletaId } }));
    expect(estado?.estado).toBe("EXECUTANDO");
    await noColetor(ctxAdmin(), (tx) => tx.coleta.update({ where: { id: coletaId }, data: { estado: "CONCLUIDA" } }));
  });

  it("funções novas não são executáveis por PUBLIC", async () => {
    const r = await dona.query(
      "SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND has_function_privilege('public', p.oid, 'EXECUTE') AND p.proname NOT LIKE 'pg\\_%'",
    );
    expect(r.rows.map((x: { proname: string }) => x.proname)).toEqual([]);
  });
});

describe("v0.1.1: teste de acesso e heartbeat", () => {
  async function pegar(coletaId: string) {
    for (let i = 0; i < 50; i++) {
      const c = await comoColetor(() => reivindicarColeta());
      if (!c) return null;
      if (c.coletaId === coletaId) return c;
    }
    return null;
  }

  it("modo TESTE faz só token + uma leitura, não grava contas nem mexe na última coleta", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    process.env.GW_GOOGLE_SA_EMAIL = "governorweb@projeto-demo.iam.gserviceaccount.com";
    process.env.GW_GOOGLE_SA_KEY_PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    const antes = await comOrganizacao(ctxAdmin(), async (tx) => ({
      contas: await tx.conta.count({ where: { conectorId: conectorGoogle } }),
      ultima: (await tx.conector.findUniqueOrThrow({ where: { id: conectorGoogle }, select: { ultimaColetaEm: true } })).ultimaColetaEm,
      estado: (await tx.conector.findUniqueOrThrow({ where: { id: conectorGoogle }, select: { estado: true } })).estado,
    }));
    const coletaId = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.coleta.create({ data: { organizacaoId: org, conectorId: conectorGoogle, solicitadaPor: admin, modo: "TESTE" } })).id);
    const pega = await pegar(coletaId);
    const { fetchFalso, chamadas } = criarFetchFalso(rotasGoogle);
    expect(await executarNoColetor(pega!, { fetchImpl: criarFetchSomenteLeitura(fetchFalso), agora: () => new Date() })).toBe("CONCLUIDA");

    // Uma chamada de token e UMA leitura de usuários (sem paginar, sem grupos, sem atividade).
    expect(chamadas.map((c) => `${c.metodo} ${new URL(c.url).pathname}`)).toEqual(["POST /token", "GET /admin/directory/v1/users"]);
    expect(new URL(chamadas[1]!.url).searchParams.get("maxResults")).toBe("1");

    const depois = await comOrganizacao(ctxAdmin(), async (tx) => ({
      contas: await tx.conta.count({ where: { conectorId: conectorGoogle } }),
      conector: await tx.conector.findUniqueOrThrow({ where: { id: conectorGoogle }, select: { ultimaColetaEm: true, estado: true } }),
      coleta: await tx.coleta.findUniqueOrThrow({ where: { id: coletaId }, select: { estado: true, resumo: true } }),
      auditoria: await tx.registroAuditoria.count({ where: { acao: "CONECTOR_TESTADO", alvoId: conectorGoogle } }),
    }));
    expect(depois.contas).toBe(antes.contas);
    expect(depois.conector.ultimaColetaEm?.getTime()).toBe(antes.ultima?.getTime());
    // Teste não altera o estado do conector (não esconde a falha de uma coleta real).
    expect(depois.conector.estado).toBe(antes.estado);
    expect(depois.coleta).toMatchObject({ estado: "CONCLUIDA", resumo: { teste: true } });
    expect(depois.auditoria).toBe(1);
  });

  it("T38: revogar a autorização interrompe coleta e teste; os dados já coletados ficam", async () => {
    const tenantId = randomUUID();
    await autorizarIdentificador(dona, org, "MICROSOFT", tenantId);
    const conectorId = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.conector.create({ data: { organizacaoId: org, tipo: "MICROSOFT", nome: "Revogado", identificadorExterno: tenantId } })).id);
    await dona.query("DELETE FROM identificador_autorizado WHERE tipo = 'MICROSOFT' AND identificador = $1", [tenantId]);
    const { fetchFalso, chamadas } = criarFetchFalso(rotasMicrosoft);
    for (const modo of ["COMPLETA", "TESTE"] as const) {
      const coletaId = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.coleta.create({ data: { organizacaoId: org, conectorId, solicitadaPor: admin, modo } })).id);
      const pega = await pegar(coletaId);
      expect(await executarNoColetor(pega!, { fetchImpl: criarFetchSomenteLeitura(fetchFalso), agora: () => new Date() })).toBe("FALHOU");
      const { erro } = await comOrganizacao(ctxAdmin(), (tx) => tx.coleta.findUniqueOrThrow({ where: { id: coletaId }, select: { erro: true } }));
      expect(erro).toMatch(/autorização/);
    }
    // Nenhuma chamada à fonte: a recusa acontece antes de pedir token ou ler dados.
    expect(chamadas.length).toBe(0);
    expect(await comOrganizacao(ctxAdmin(), (tx) => tx.conector.count({ where: { id: conectorId } }))).toBe(1);
  });

  it("modo TESTE com permissão negada falha com mensagem segura, sem mexer no conector, e audita o teste", async () => {
    const estadoAntes = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.conector.findUniqueOrThrow({ where: { id: conectorGoogle }, select: { estado: true } })).estado);
    const coletaId = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.coleta.create({ data: { organizacaoId: org, conectorId: conectorGoogle, solicitadaPor: admin, modo: "TESTE" } })).id);
    const pega = await pegar(coletaId);
    const { fetchFalso } = criarFetchFalso({ ...rotasGoogle, "GET admin.googleapis.com/admin/directory/v1/users": { status: 403, corpo: { error: "detalhe interno do provedor" } } });
    expect(await executarNoColetor(pega!, { fetchImpl: criarFetchSomenteLeitura(fetchFalso), agora: () => new Date() })).toBe("FALHOU");
    const r = await comOrganizacao(ctxAdmin(), async (tx) => ({
      coleta: await tx.coleta.findUniqueOrThrow({ where: { id: coletaId }, select: { erro: true } }),
      conector: await tx.conector.findUniqueOrThrow({ where: { id: conectorGoogle }, select: { estado: true } }),
      auditoria: await tx.registroAuditoria.findFirst({ where: { acao: "CONECTOR_TESTADO", alvoId: conectorGoogle }, orderBy: { criadoEm: "desc" }, select: { detalhes: true } }),
    }));
    expect(r.coleta.erro).not.toContain("detalhe interno");
    expect(r.conector.estado).toBe(estadoAntes);
    expect(r.auditoria?.detalhes).toMatchObject({ resultado: "falha" });
  });

  it("heartbeat: no máximo 50 instâncias", async () => {
    await dona.query("DELETE FROM coletor_instancia");
    for (let i = 0; i < 50; i++) await coletor.query("SELECT coletor_heartbeat($1, '')", [`limite-${i}`]);
    await expect(coletor.query("SELECT coletor_heartbeat('mais-uma', '')")).rejects.toThrow(/limite/);
    // Instância já registrada continua podendo renovar o sinal.
    await coletor.query("SELECT coletor_heartbeat('limite-0', '')");
    await dona.query("DELETE FROM coletor_instancia");
  });

  it("heartbeat: a aplicação registra pela função e lê, mas não escreve direto na tabela", async () => {
    await coletor.query("SELECT coletor_heartbeat($1, $2)", ["teste-host:1", "0.1.1"]);
    await coletor.query("SELECT coletor_heartbeat($1, $2)", ["teste-host:1", "0.1.1"]);
    const r = await app.query("SELECT count(*)::int AS n, max(visto_em) AS visto FROM coletor_instancia WHERE instancia = 'teste-host:1'");
    expect(r.rows[0].n).toBe(1);
    // Regressão: data gerada pelo banco (now()) lida pelo Prisma tem de bater com o relógio,
    // mesmo quando o servidor usa outro fuso padrão (a conexão fixa TimeZone=UTC).
    const lido = await comOrganizacao(ctxAdmin(), (tx) => tx.coletorInstancia.findUniqueOrThrow({ where: { instancia: "teste-host:1" } }));
    expect(Math.abs(lido.vistoEm.getTime() - Date.now())).toBeLessThan(60_000);
    await expect(app.query("INSERT INTO coletor_instancia (instancia) VALUES ('invasor')")).rejects.toThrow();
    await expect(app.query("DELETE FROM coletor_instancia")).rejects.toThrow();
  });
});

describe("v0.2.0: aplicativos e devices", () => {
  it("grava aplicativos com metadados das credenciais e devices ligados às pessoas", async () => {
    const r = await comOrganizacao(ctxAdmin(), async (tx) => ({
      apps: await tx.aplicativo.count({ where: { conectorId: conectorMs } }),
      creds: await tx.credencialAplicativo.findMany({ select: { tipo: true, fim: true } }),
      nbAna: await tx.dispositivo.findFirst({ where: { conectorId: conectorMs, idExterno: "d-ana" }, include: { contas: { include: { conta: { select: { login: true, pessoaId: true } } } } } }),
      googleDevs: await tx.dispositivo.count({ where: { conectorId: conectorGoogle } }),
    }));
    expect(r.apps).toBe(4);
    expect(r.creds.every((c) => c.fim instanceof Date)).toBe(true);
    expect(r.nbAna?.criptografado).toBe(false);
    expect(r.nbAna?.contas[0]?.conta.pessoaId).toBeTruthy();
    expect(r.googleDevs).toBe(2);
  });

  it("gera as constatações de credencial e device, com a pessoa no device", async () => {
    const k = await comOrganizacao(ctxAdmin(), (tx) =>
      tx.constatacao.findMany({ where: { resolvidaEm: null, regra: { in: ["CREDENCIAL_VENCIDA", "CREDENCIAL_VENCENDO", "SEGREDO_VALIDADE_LONGA", "APLICATIVO_SEM_DONO", "DISPOSITIVO_SEM_CRIPTOGRAFIA", "DISPOSITIVO_NAO_CONFORME", "DISPOSITIVO_SEM_CONTATO"] } }, select: { regra: true, pessoaId: true, severidade: true } }),
    );
    const regras = new Set(k.map((x) => x.regra));
    for (const r of ["CREDENCIAL_VENCIDA", "CREDENCIAL_VENCENDO", "SEGREDO_VALIDADE_LONGA", "APLICATIVO_SEM_DONO", "DISPOSITIVO_SEM_CRIPTOGRAFIA", "DISPOSITIVO_NAO_CONFORME", "DISPOSITIVO_SEM_CONTATO"]) expect(regras).toContain(r);
    expect(k.find((x) => x.regra === "DISPOSITIVO_SEM_CRIPTOGRAFIA")?.pessoaId).toBeTruthy();
    expect(k.find((x) => x.regra === "CREDENCIAL_VENCIDA")?.severidade).toBe("ALTA");
  });

  it("403 no Intune ou nos devices não apaga o inventário já salvo", async () => {
    const negado = { status: 403, corpo: { error: { code: "Forbidden" } } };
    const semIntune = await snapshotMicrosoft({ ...rotasMicrosoft, "GET graph.microsoft.com/v1.0/deviceManagement/managedDevices": negado });
    const semNada = await snapshotMicrosoft({ ...rotasMicrosoft, "GET graph.microsoft.com/v1.0/devices": negado, "GET graph.microsoft.com/v1.0/applications": negado, "GET graph.microsoft.com/v1.0/servicePrincipals": negado });
    expect(semNada.dispositivos).toBeUndefined();
    expect(semNada.aplicativos).toBeUndefined();
    const contar = () => comOrganizacao(ctxAdmin(), async (tx) => ({ devs: await tx.dispositivo.count({ where: { conectorId: conectorMs } }), apps: await tx.aplicativo.count({ where: { conectorId: conectorMs } }) }));
    const antes = await contar();
    await noColetor(ctxAdmin(), async (tx) => {
      await persistirSnapshot(tx, org, conectorMs, semIntune, AGORA);
      await recalcularPostura(tx, org, AGORA);
    }, { timeoutMs: 60_000 });
    expect((await contar()).devs).toBe(antes.devs); // intune:m-antigo continua
    // Sem o Intune lido, a criptografia salva é mantida e a constatação não é "resolvida" à toa.
    const depois = await comOrganizacao(ctxAdmin(), async (tx) => ({
      nbAna: await tx.dispositivo.findFirst({ where: { conectorId: conectorMs, idExterno: "d-ana" }, select: { criptografado: true } }),
      aberta: await tx.constatacao.count({ where: { regra: "DISPOSITIVO_SEM_CRIPTOGRAFIA", resolvidaEm: null } }),
    }));
    expect(depois.nbAna?.criptografado).toBe(false);
    expect(depois.aberta).toBeGreaterThan(0);
    await noColetor(ctxAdmin(), (tx) => persistirSnapshot(tx, org, conectorMs, semNada, AGORA), { timeoutMs: 60_000 });
    expect(await contar()).toEqual(antes);
  });

  it("constatações de credencial e device mantêm a mesma identidade entre coletas", async () => {
    const ler = () => comOrganizacao(ctxAdmin(), (tx) =>
      tx.constatacao.findMany({ where: { resolvidaEm: null, regra: { in: ["CREDENCIAL_VENCIDA", "CREDENCIAL_VENCENDO", "SEGREDO_VALIDADE_LONGA", "DISPOSITIVO_SEM_CRIPTOGRAFIA"] } }, select: { id: true, primeiraVezEm: true }, orderBy: { id: "asc" } }),
    );
    const antes = await ler();
    const ms = await snapshotMicrosoft();
    await noColetor(ctxAdmin(), async (tx) => {
      await persistirSnapshot(tx, org, conectorMs, ms, AGORA);
      await recalcularPostura(tx, org, new Date(AGORA.getTime() + 60_000));
    }, { timeoutMs: 60_000 });
    expect(await ler()).toEqual(antes);
  });

  it("não grava device nem credencial apontando para outra organização", async () => {
    await expect(
      noColetor({ organizacaoId: orgB, operadorId: adminB }, (tx) => tx.dispositivo.create({ data: { organizacaoId: org, conectorId: conectorMs, idExterno: "invasor", origem: "ENTRA", conformidade: "DESCONHECIDA" } })),
    ).rejects.toThrow();
    await expect(coletor.query("INSERT INTO credencial_aplicativo (organizacao_id, aplicativo_id, id_externo, tipo) VALUES ($1, gen_random_uuid(), 'x', 'SEGREDO')", [org])).rejects.toThrow();
  });
});


describe("v0.2.0-alpha.2: conector Azure DevOps", () => {
  it("unifica as contas do DevOps com a pessoa do Entra e aponta admin da coleção ainda ativo depois de desligado", async () => {
    const { criarClienteDevOps } = await import("@/lib/coleta/devops/cliente");
    const { coletarDevOps } = await import("@/lib/coleta/devops/coletor");
    const { rotasDevOps } = await import("@/test/graph-falso");
    const falso = criarFetchFalso(rotasDevOps);
    const snapshot = await coletarDevOps(criarClienteDevOps({ organizacao: "empresa-demo", token: async () => "t", fetchImpl: criarFetchSomenteLeitura(falso.fetchFalso), esperar: async () => {} }), "empresa-demo", { eventosDesde: new Date(AGORA.getTime() - 7 * 86_400_000) });
    const { derivarPapeisViaGruposEntra } = await import("@/lib/identidade/devops-entra");

    const devId = await comOrganizacao(ctxAdmin(), async (tx) => (await tx.conector.create({ data: { organizacaoId: org, tipo: "AZURE_DEVOPS", nome: "DevOps demo", identificadorExterno: "empresa-demo", configuracao: { tenantId: TENANT } } })).id);
    const r = await noColetor(ctxAdmin(), async (tx) => {
      const dev = { id: devId };
      await persistirSnapshot(tx, org, dev.id, snapshot, AGORA);
      await unificarPessoas(tx, org);
      await derivarPapeisViaGruposEntra(tx, org, AGORA);
      await recalcularPostura(tx, org, AGORA);
      const diegoDevOps = await tx.conta.findFirst({ where: { conectorId: dev.id, idExterno: "aad.diego" }, select: { id: true, pessoaId: true } });
      const diegoEntra = await tx.conta.findFirst({ where: { conectorId: conectorMs, idExterno: "u-diego" }, select: { pessoaId: true } });
      const orfa = await tx.constatacao.findFirst({ where: { regra: "CONTA_ORFA", contaId: diegoDevOps?.id, resolvidaEm: null }, select: { severidade: true } });
      const pca = await tx.papelAtribuido.count({ where: { contaId: diegoDevOps?.id, privilegiado: true } });
      const pessoaDe = async (conectorId: string, idExterno: string) => (await tx.conta.findFirstOrThrow({ where: { conectorId, idExterno }, select: { pessoaId: true } })).pessoaId;
      const papeisDe = async (idExterno: string) => (await tx.papelAtribuido.findMany({ where: { conta: { conectorId: dev.id, idExterno } }, select: { papelNome: true, privilegiado: true } })).map((p) => p.papelNome);
      return {
        diegoDevOps, diegoEntra, orfa, pca, dev: dev.id,
        brunoDevOps: await pessoaDe(dev.id, "aad.bruno"), brunoEntra: await pessoaDe(conectorMs, "u-bruno"),
        extDevOps: await pessoaDe(dev.id, "aad.ext"), guestEntra: await pessoaDe(conectorMs, "u-guest"), carlaEntra: await pessoaDe(conectorMs, "u-carla"),
        msaCarla: await pessoaDe(dev.id, "msa.carla"),
        papeisBruno: await papeisDe("aad.bruno"), papeisAna: await papeisDe("aad.ana"),
      };
    }, { timeoutMs: 60_000 });

    expect(r.diegoDevOps?.pessoaId).toBeTruthy();
    expect(r.diegoDevOps?.pessoaId).toBe(r.diegoEntra?.pessoaId);
    expect(r.pca).toBe(1);
    // Admin da coleção ativo no DevOps com a pessoa desativada no Entra: crítico.
    expect(r.orfa?.severidade).toBe("CRITICA");

    // #43: vínculo pelo objectId (sem diferenciar maiúsculas), não pelo e-mail
    expect(r.brunoDevOps).toBe(r.brunoEntra);
    // Convidado externo com o e-mail da Carla vai para a pessoa do convidado, não para a Carla
    expect(r.extDevOps).toBe(r.guestEntra);
    expect(r.extDevOps).not.toBe(r.carlaEntra);
    // Conta Microsoft pessoal com o e-mail da Carla não é unificada
    expect(r.msaCarla).toBeNull();
    // Admin pelo grupo "TI" do Entra aninhado no PCA aparece com a role privilegiada
    expect(r.papeisBruno).toEqual(["Project Collection Administrators (pelo grupo do Entra TI)"]);
    expect(r.papeisAna).toEqual(expect.arrayContaining(["Project Administrators", "Project Collection Administrators (pelo grupo do Entra TI)"]));
    // Log de auditoria do DevOps na timeline, ligado à conta pelo login
    // A timeline é lida pela web (o coletor só grava eventos).
    expect(await comOrganizacao(ctxAdmin(), (tx) => tx.evento.count({ where: { contaId: r.diegoDevOps?.id, fonte: "DEVOPS_AUDITORIA" } }))).toBe(1);
  });

  it("objectId ausente no Entra: antes da 1ª coleta do Microsoft vale o e-mail; depois, constatação crítica", async () => {
    const r = await noColetor(ctxAdmin(), async (tx) => {
      const dev = await tx.conector.findFirstOrThrow({ where: { tipo: "AZURE_DEVOPS" }, select: { id: true } });
      const diego = await tx.conta.findFirstOrThrow({ where: { conectorId: dev.id, idExterno: "aad.diego" }, select: { id: true, dados: true } });
      // Diego foi apagado no Entra (outro objectId) e segue admin da coleção no DevOps.
      await tx.conta.update({ where: { id: diego.id }, data: { dados: { ...(diego.dados as object), idNaOrigem: "apagado-no-entra" } } });

      await tx.conector.update({ where: { id: conectorMs }, data: { ultimaColetaEm: null } });
      await unificarPessoas(tx, org);
      await recalcularPostura(tx, org, AGORA);
      const antes = {
        pessoa: (await tx.conta.findUniqueOrThrow({ where: { id: diego.id }, select: { pessoaId: true } })).pessoaId,
        semIdentidade: await tx.constatacao.count({ where: { regra: "CONTA_SEM_IDENTIDADE_ENTRA", resolvidaEm: null } }),
      };

      await tx.conector.update({ where: { id: conectorMs }, data: { ultimaColetaEm: AGORA } });
      // Grupo do Entra que o conector Microsoft não leu, dentro do PCA
      const pca = await tx.grupo.findFirstOrThrow({ where: { conectorId: dev.id, idExterno: "vssgp.pca" }, select: { id: true, dados: true } });
      const d = pca.dados as { papelAdmin: object; gruposEntra: object[] };
      await tx.grupo.update({ where: { id: pca.id }, data: { dados: { ...d, gruposEntra: [...d.gruposEntra, { objectId: "g-nao-lido", nome: "Admins DevOps" }] } } });
      await unificarPessoas(tx, org);
      await recalcularPostura(tx, org, AGORA);
      const depois = {
        pessoa: (await tx.conta.findUniqueOrThrow({ where: { id: diego.id }, select: { pessoaId: true } })).pessoaId,
        semIdentidade: await tx.constatacao.findFirst({ where: { regra: "CONTA_SEM_IDENTIDADE_ENTRA", contaId: diego.id, resolvidaEm: null }, select: { severidade: true } }),
        naoExpandido: await tx.constatacao.findMany({ where: { regra: "GRUPO_ADMIN_NAO_EXPANDIDO", resolvidaEm: null }, select: { severidade: true, titulo: true } }),
      };
      // Restaura para os testes seguintes
      await tx.conta.update({ where: { id: diego.id }, data: { dados: diego.dados as object } });
      await tx.grupo.update({ where: { id: pca.id }, data: { dados: d } });
      return { antes, depois };
    }, { timeoutMs: 60_000 });
    expect(r.antes.pessoa).toBeTruthy();
    expect(r.antes.semIdentidade).toBe(0);
    expect(r.depois.pessoa).toBeNull();
    expect(r.depois.semIdentidade?.severidade).toBe("CRITICA");
    expect(r.depois.naoExpandido).toEqual([{ severidade: "MEDIA", titulo: expect.stringContaining("Admins DevOps") }]);
  });

  it("papel derivado some quando a pessoa sai do grupo do Entra (recalcula a cada coleta)", async () => {
    const { derivarPapeisViaGruposEntra } = await import("@/lib/identidade/devops-entra");
    const r = await noColetor(ctxAdmin(), async (tx) => {
      const ti = await tx.grupo.findFirstOrThrow({ where: { conectorId: conectorMs, idExterno: "g-ti" }, select: { id: true } });
      const bruno = await tx.conta.findFirstOrThrow({ where: { conectorId: conectorMs, idExterno: "u-bruno" }, select: { id: true } });
      await tx.contaGrupo.delete({ where: { contaId_grupoId: { contaId: bruno.id, grupoId: ti.id } } });
      await derivarPapeisViaGruposEntra(tx, org, AGORA);
      return tx.papelAtribuido.count({ where: { conta: { idExterno: "aad.bruno" }, papelIdExterno: { contains: ":via-entra:" } } });
    }, { timeoutMs: 60_000 });
    expect(r).toBe(0);
  });
});
