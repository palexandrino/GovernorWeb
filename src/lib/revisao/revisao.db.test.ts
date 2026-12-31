/**
 * Revisão de acesso contra PostgreSQL real: abertura e encerramento só pelas funções (ADMIN), foto
 * gerada pelo banco, decisão em nome próprio e nunca sobre o próprio acesso, campanha encerrada
 * imutável, isolamento entre organizações e nada para o coletor.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { poolColetor } from "@/test/papeis";

const urlApp = process.env.DATABASE_URL;
const urlDona = process.env.DATABASE_URL_MIGRATE;
if (!urlApp || !urlDona) throw new Error("Defina DATABASE_URL e DATABASE_URL_MIGRATE para os testes de banco.");
const app = new Pool({ connectionString: urlApp, max: 3 });
const dona = new Pool({ connectionString: urlDona, max: 2 });
const coletor = poolColetor(2);

let org: string;
let orgB: string;
let ana: string; // ADMIN; dona da conta ana@ revisada
let bruno: string; // ADMIN
let leitor: string;
let conector: string;
let conectorB: string;
const sufixo = randomUUID().slice(0, 8);
const emailAna = `ana.${sufixo}@demo.example`;
const contas = new Map<string, string>();

async function operador(nome: string, email: string): Promise<string> {
  return (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, $3) AS id", [randomUUID(), email, nome])).rows[0].id;
}

async function na<T = Record<string, unknown>>(pool: Pool, organizacao: string, operadorId: string | null, sql: string, valores: unknown[] = []): Promise<T[]> {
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

async function conectorDireto(organizacao: string, nome: string): Promise<string> {
  const c = await dona.connect();
  try {
    await c.query("BEGIN");
    await c.query("ALTER TABLE conector NO FORCE ROW LEVEL SECURITY");
    await c.query("ALTER TABLE conector DISABLE TRIGGER USER");
    const id = (await c.query("INSERT INTO conector (organizacao_id, tipo, nome, identificador_externo) VALUES ($1, 'MICROSOFT', $2, $3) RETURNING id", [organizacao, nome, randomUUID()])).rows[0].id;
    await c.query("ALTER TABLE conector ENABLE TRIGGER USER");
    await c.query("ALTER TABLE conector FORCE ROW LEVEL SECURITY");
    await c.query("COMMIT");
    return id;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

const abrir = (operadorId: string, escopo: string, extra: { conector?: string | null; prazo?: string; organizacao?: string } = {}) =>
  na<{ id: string }>(app, extra.organizacao ?? org, operadorId, "SELECT revisao_abrir($1, $2, $3, now() + $4::interval) AS id", [`Revisão ${escopo}`, escopo, extra.conector ?? null, extra.prazo ?? "14 days"]);

beforeAll(async () => {
  org = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Revisão ${sufixo}`])).rows[0].id;
  orgB = (await dona.query("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [`Outra ${sufixo}`])).rows[0].id;
  ana = await operador("Ana", emailAna);
  bruno = await operador("Bruno", `bruno.${sufixo}@demo.example`);
  leitor = await operador("Auditoria", `auditoria.${sufixo}@demo.example`);
  await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN'), ($1, $3, 'ADMIN'), ($1, $4, 'LEITOR'), ($5, $2, 'ADMIN')", [org, ana, bruno, leitor, orgB]);
  conector = await conectorDireto(org, "Tenant Demo");
  conectorB = await conectorDireto(orgB, "Tenant da outra");
  // Pessoa da Ana com duas contas: a do Entra (login = e-mail dela) e outra com login diferente.
  const { id: pessoaAna } = (await na<{ id: string }>(coletor, org, null, "INSERT INTO pessoa (organizacao_id, nome_exibicao) VALUES ($1, 'Ana') RETURNING id", [org]))[0]!;
  const criarConta = async (idExterno: string, extra: { login: string; tipo?: string; pessoa?: string | null; ultimoLogin?: string | null }) => {
    const linhas = await na<{ id: string }>(
      coletor,
      org,
      null,
      "INSERT INTO conta (organizacao_id, conector_id, id_externo, login, tipo, habilitada, mfa_registrado, ultimo_login_em, pessoa_id) VALUES ($1, $2, $3, $4, $5, true, true, $6, $7) RETURNING id",
      [org, conector, idExterno, extra.login, extra.tipo ?? "USUARIO", extra.ultimoLogin === undefined ? new Date() : extra.ultimoLogin, extra.pessoa ?? null],
    );
    const id = linhas[0]!.id;
    contas.set(idExterno, id);
    return id;
  };
  const contaAna = await criarConta("u-ana", { login: emailAna, pessoa: pessoaAna });
  const contaAnaAdmin = await criarConta("u-ana-adm", { login: `adm-ana.${sufixo}@demo.example`, pessoa: pessoaAna });
  const contaCarla = await criarConta("u-carla", { login: `carla.${sufixo}@demo.example` });
  await criarConta("u-convidado", { login: `parceiro.${sufixo}@externo.example`, tipo: "CONVIDADO", ultimoLogin: null });
  await criarConta("u-diego", { login: `diego.${sufixo}@demo.example` });
  for (const [conta, papel] of [[contaAna, "Global Administrator"], [contaAnaAdmin, "Security Administrator"], [contaCarla, "User Administrator"]] as const) {
    await na(coletor, org, null, "INSERT INTO papel_atribuido (organizacao_id, conta_id, papel_id_externo, papel_nome, escopo, atribuicao, privilegiado) VALUES ($1, $2, $3, $4, '/', 'ATIVA', true)", [org, conta, `role-${papel}`, papel]);
  }
});

afterAll(async () => {
  await Promise.all([app.end(), dona.end(), coletor.end()]);
});

describe("abertura", () => {
  it("a web não insere campanha nem itens diretamente: a foto sai do banco", async () => {
    await expect(na(app, org, ana, "INSERT INTO revisao_acesso (organizacao_id, nome, escopo, prazo_em, criada_por) VALUES ($1, 'x', 'CONVIDADOS', now() + interval '1 day', $2)", [org, ana])).rejects.toThrow(/permission denied/);
    await expect(na(app, org, ana, "INSERT INTO revisao_item (organizacao_id, revisao_id, conta_id, conector_nome, conta_login, tipo_conta) VALUES ($1, $1, $1, 'x', 'x', 'USUARIO')", [org])).rejects.toThrow(/permission denied/);
  });
  it("só ADMIN abre; prazo, escopo e conector são conferidos", async () => {
    await expect(abrir(leitor, "PRIVILEGIADAS")).rejects.toThrow(/só ADMIN/);
    await expect(abrir(ana, "PRIVILEGIADAS", { prazo: "-1 day" })).rejects.toThrow(/prazo/);
    await expect(abrir(ana, "PRIVILEGIADAS", { prazo: "200 days" })).rejects.toThrow(/prazo/);
    await expect(abrir(ana, "QUALQUER")).rejects.toThrow(/escopo inválido/);
    await expect(abrir(ana, "CONECTOR", { conector: conectorB })).rejects.toThrow(/conector não encontrado/);
    // Organização B sem conta nenhuma: escopo vazio não vira campanha.
    await expect(abrir(ana, "CONVIDADOS", { organizacao: orgB })).rejects.toThrow(/nenhuma conta no escopo/);
    expect(await na(app, orgB, ana, "SELECT id FROM revisao_acesso")).toHaveLength(0);
  });
  it("a foto traz as contas do escopo com as roles privilegiadas, e não muda depois", async () => {
    const { id } = (await abrir(ana, "PRIVILEGIADAS"))[0]!;
    const itens = await na<{ conta_login: string; papeis: { papel: string }[]; decisao: string }>(app, org, leitor, "SELECT conta_login, papeis, decisao FROM revisao_item WHERE revisao_id = $1 ORDER BY conta_login", [id]);
    expect(itens.map((i) => i.conta_login)).toEqual([`adm-ana.${sufixo}@demo.example`, emailAna, `carla.${sufixo}@demo.example`].sort());
    expect(itens.every((i) => i.decisao === "PENDENTE")).toBe(true);
    expect(itens.find((i) => i.conta_login === emailAna)?.papeis.map((p) => p.papel)).toEqual(["Global Administrator"]);
    // A web não reescreve a foto.
    await expect(na(app, org, ana, "UPDATE revisao_item SET conta_login = 'outra', papeis = '[]' WHERE revisao_id = $1", [id])).rejects.toThrow(/permission denied/);
    await expect(na(app, org, ana, "UPDATE revisao_acesso SET estado = 'ENCERRADA' WHERE id = $1", [id])).rejects.toThrow(/permission denied/);
    await expect(na(app, org, ana, "DELETE FROM revisao_item WHERE revisao_id = $1", [id])).rejects.toThrow(/permission denied/);
  });
  it("convidados e inativas há 90 dias", async () => {
    const { id: convidados } = (await abrir(bruno, "CONVIDADOS"))[0]!;
    expect((await na<{ conta_login: string }>(app, org, bruno, "SELECT conta_login FROM revisao_item WHERE revisao_id = $1", [convidados])).map((i) => i.conta_login)).toEqual([`parceiro.${sufixo}@externo.example`]);
    const { id: inativas } = (await abrir(bruno, "INATIVAS_90D"))[0]!;
    expect((await na<{ conta_login: string }>(app, org, bruno, "SELECT conta_login FROM revisao_item WHERE revisao_id = $1", [inativas])).map((i) => i.conta_login)).toEqual([`parceiro.${sufixo}@externo.example`]);
    const { id: todas } = (await abrir(bruno, "CONECTOR", { conector }))[0]!;
    expect(await na(app, org, bruno, "SELECT id FROM revisao_item WHERE revisao_id = $1", [todas])).toHaveLength(5);
  });
});

describe("decisão", () => {
  let revisao: string;
  const item = async (login: string) => (await na<{ id: string }>(app, org, leitor, "SELECT id FROM revisao_item WHERE revisao_id = $1 AND conta_login = $2", [revisao, login]))[0]!.id;
  const decidir = (operadorId: string, itemId: string, decisao: string, justificativa: string | null = null, por: string = operadorId) =>
    na(app, org, operadorId, "UPDATE revisao_item SET decisao = $2, justificativa = $3, decidida_por = $4 WHERE id = $1 RETURNING decidida_em", [itemId, decisao, justificativa, por]);

  beforeAll(async () => {
    revisao = (await abrir(bruno, "PRIVILEGIADAS"))[0]!.id;
  });

  it("ADMIN decide em nome próprio, com data carimbada pelo banco", async () => {
    const [r] = await decidir(bruno, await item(emailAna), "MANTER");
    expect(r?.decidida_em).toBeInstanceOf(Date);
    await expect(decidir(bruno, await item(emailAna), "MANTER", null, ana)).rejects.toThrow(/row-level security|operador da sessão/);
  });
  it("ninguém revisa o próprio acesso, nem outra conta da mesma pessoa", async () => {
    await expect(decidir(ana, await item(emailAna), "MANTER")).rejects.toThrow(/ninguém revisa o próprio acesso/);
    await expect(decidir(ana, await item(`adm-ana.${sufixo}@demo.example`), "MANTER")).rejects.toThrow(/ninguém revisa o próprio acesso/);
    expect(await decidir(ana, await item(`carla.${sufixo}@demo.example`), "MANTER")).toHaveLength(1);
  });
  it("revogar exige motivo; pendente e sem decisão não são escolhas da web", async () => {
    await expect(decidir(bruno, await item(`carla.${sufixo}@demo.example`), "REVOGAR")).rejects.toThrow(/revisao_item_revogar_motivo/);
    expect(await decidir(bruno, await item(`carla.${sufixo}@demo.example`), "REVOGAR", "Saiu da equipe de identidade")).toHaveLength(1);
    await expect(decidir(bruno, await item(`carla.${sufixo}@demo.example`), "SEM_DECISAO")).rejects.toThrow(/sem decisão/);
    await expect(decidir(bruno, await item(`carla.${sufixo}@demo.example`), "PENDENTE")).rejects.toThrow(/decisão inválida/);
  });
  it("LEITOR não decide (a RLS não entrega a linha)", async () => {
    expect(await decidir(leitor, await item(`adm-ana.${sufixo}@demo.example`), "MANTER")).toHaveLength(0);
  });
  it("encerrar: pendente vira sem decisão e tudo fica definitivo", async () => {
    await expect(na(app, org, leitor, "SELECT revisao_encerrar($1)", [revisao])).rejects.toThrow(/só ADMIN/);
    await expect(na(app, orgB, ana, "SELECT revisao_encerrar($1)", [revisao])).rejects.toThrow(/não encontrada/);
    const { n } = (await na<{ n: number }>(app, org, ana, "SELECT revisao_encerrar($1) AS n", [revisao]))[0]!;
    expect(n).toBe(1);
    const r = await na<{ estado: string; encerrada_por: string }>(app, org, leitor, "SELECT estado, encerrada_por FROM revisao_acesso WHERE id = $1", [revisao]);
    expect(r[0]).toMatchObject({ estado: "ENCERRADA", encerrada_por: ana });
    expect((await na<{ decisao: string }>(app, org, leitor, "SELECT decisao FROM revisao_item WHERE revisao_id = $1 ORDER BY conta_login", [revisao])).map((i) => i.decisao).sort()).toEqual(["MANTER", "REVOGAR", "SEM_DECISAO"]);
    await expect(decidir(bruno, await item(`adm-ana.${sufixo}@demo.example`), "MANTER")).rejects.toThrow(/revisão encerrada/);
    await expect(na(app, org, ana, "SELECT revisao_encerrar($1)", [revisao])).rejects.toThrow(/já encerrada/);
  });
});

describe("isolamento", () => {
  it("outra organização não vê nada e o coletor não alcança as tabelas", async () => {
    expect(await na(app, orgB, ana, "SELECT id FROM revisao_acesso")).toHaveLength(0);
    expect(await na(app, orgB, ana, "SELECT id FROM revisao_item")).toHaveLength(0);
    await expect(na(coletor, org, null, "SELECT id FROM revisao_item")).rejects.toThrow(/permission denied/);
    await expect(na(coletor, org, null, "SELECT revisao_abrir('x', 'CONVIDADOS', NULL, now() + interval '1 day')")).rejects.toThrow(/permission denied/);
  });
});

describe("segregação de funções reforçada (revisão independente)", () => {
  const decidirComo = (operadorId: string, itemId: string) =>
    na(app, org, operadorId, "UPDATE revisao_item SET decisao = 'MANTER', decidida_por = $2 WHERE id = $1 RETURNING id", [itemId, operadorId]);
  const itemDe = async (revisao: string, login: string) => (await na<{ id: string }>(app, org, leitor, "SELECT id FROM revisao_item WHERE revisao_id = $1 AND conta_login = $2", [revisao, login]))[0]!.id;
  const vincular = (contaId: string, pessoaId: string | null) => na(app, org, bruno, "UPDATE conta SET pessoa_id = $2 WHERE id = $1 RETURNING id", [contaId, pessoaId]);

  it("tirar o vínculo da própria conta e pôr de volta não abre brecha (a foto lembra a pessoa)", async () => {
    const revisao = (await abrir(bruno, "PRIVILEGIADAS"))[0]!.id;
    const contaAna = contas.get("u-ana")!;
    const pessoaAna = (await na<{ pessoa_id: string }>(app, org, leitor, "SELECT pessoa_id FROM conta WHERE id = $1", [contaAna]))[0]!.pessoa_id;
    await vincular(contaAna, null);
    try {
      await expect(decidirComo(ana, await itemDe(revisao, `adm-ana.${sufixo}@demo.example`))).rejects.toThrow(/ninguém revisa o próprio acesso/);
    } finally {
      await vincular(contaAna, pessoaAna);
    }
  });

  it("conta sem pessoa na foto e vinculada depois também é reconhecida", async () => {
    const pessoaAna = (await na<{ pessoa_id: string }>(app, org, leitor, "SELECT pessoa_id FROM conta WHERE id = $1", [contas.get("u-ana")!]))[0]!.pessoa_id;
    const revisao = (await abrir(bruno, "CONVIDADOS"))[0]!.id;
    const convidado = contas.get("u-convidado")!;
    await vincular(convidado, pessoaAna);
    try {
      await expect(decidirComo(ana, await itemDe(revisao, `parceiro.${sufixo}@externo.example`))).rejects.toThrow(/ninguém revisa o próprio acesso/);
    } finally {
      await vincular(convidado, null);
    }
  });

  it("identidade forte: a conta com o id do login do operador é dele, mesmo com e-mail diferente", async () => {
    const sujeito = `oid-${randomUUID()}`;
    const carol = (await app.query("SELECT operador_registrar_login('ENTRA', $1, $2, 'Carol') AS id", [sujeito, `carol.pessoal.${sufixo}@outro.example`])).rows[0].id as string;
    await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN')", [org, carol]);
    const conta = (await na<{ id: string }>(coletor, org, null, "INSERT INTO conta (organizacao_id, conector_id, id_externo, login, tipo, habilitada) VALUES ($1, $2, $3, $4, 'USUARIO', true) RETURNING id", [org, conector, sujeito, `c.admin.${sufixo}@demo.example`]))[0]!.id;
    await na(coletor, org, null, "INSERT INTO papel_atribuido (organizacao_id, conta_id, papel_id_externo, papel_nome, escopo, atribuicao, privilegiado) VALUES ($1, $2, 'role-x', 'Privileged Role Administrator', '/', 'ATIVA', true)", [org, conta]);
    const revisao = (await abrir(bruno, "PRIVILEGIADAS"))[0]!.id;
    await expect(decidirComo(carol, await itemDe(revisao, `c.admin.${sufixo}@demo.example`))).rejects.toThrow(/ninguém revisa o próprio acesso/);
  });

  it("e-mail com espaço, maiúsculas ou largura cheia não engana a comparação", async () => {
    const conta = (await na<{ id: string }>(coletor, org, null, "INSERT INTO conta (organizacao_id, conector_id, id_externo, login, tipo, habilitada) VALUES ($1, $2, 'u-ana-alias', $3, 'CONVIDADO', true) RETURNING id", [org, conector, ` ${emailAna.toUpperCase().replace("A", "Ａ")} `]))[0]!.id;
    const revisao = (await abrir(bruno, "CONVIDADOS"))[0]!.id;
    const item = (await na<{ id: string }>(app, org, leitor, "SELECT id FROM revisao_item WHERE revisao_id = $1 AND conta_id = $2", [revisao, conta]))[0]!.id;
    await expect(decidirComo(ana, item)).rejects.toThrow(/ninguém revisa o próprio acesso/);
  });

  it("LEITOR não muda vínculo de pessoa direto no banco", async () => {
    expect(await na(app, org, leitor, "UPDATE conta SET pessoa_id = NULL WHERE id = $1 RETURNING id", [contas.get("u-diego")!])).toHaveLength(0);
  });

  it("a foto guarda id e escopo inteiros e marca quando corta em 30 roles", async () => {
    const escopoLongo = `/subscriptions/${randomUUID()}/resourceGroups/${"rg-".repeat(40)}/providers/Microsoft.Storage/storageAccounts/conta`;
    const conta = (await na<{ id: string }>(coletor, org, null, "INSERT INTO conta (organizacao_id, conector_id, id_externo, login, tipo, habilitada) VALUES ($1, $2, 'u-muitas', $3, 'USUARIO', true) RETURNING id", [org, conector, `muitas.${sufixo}@demo.example`]))[0]!.id;
    for (let i = 0; i < 31; i++) {
      await na(coletor, org, null, "INSERT INTO papel_atribuido (organizacao_id, conta_id, papel_id_externo, papel_nome, escopo, atribuicao, privilegiado) VALUES ($1, $2, $3, $4, $5, 'ATIVA', true)", [org, conta, `role-${"x".repeat(200)}-${i}`, `Role ${"y".repeat(180)} ${i}`, escopoLongo]);
    }
    const revisao = (await abrir(bruno, "PRIVILEGIADAS"))[0]!.id;
    const [item] = await na<{ papeis: { escopo: string }[]; papeis_truncados: boolean }>(app, org, leitor, "SELECT papeis, papeis_truncados FROM revisao_item WHERE revisao_id = $1 AND conta_id = $2", [revisao, conta]);
    expect(item?.papeis).toHaveLength(30);
    expect(item?.papeis[0]?.escopo).toBe(escopoLongo);
    expect(item?.papeis_truncados).toBe(true);
  });
});

describe("corrida entre encerrar e decidir", () => {
  it("decisão que chega durante o encerramento espera e encontra a campanha encerrada", async () => {
    const revisao = (await abrir(bruno, "PRIVILEGIADAS"))[0]!.id;
    const item = (await na<{ id: string }>(app, org, leitor, "SELECT id FROM revisao_item WHERE revisao_id = $1 AND conta_login = $2", [revisao, `carla.${sufixo}@demo.example`]))[0]!.id;
    await na(app, org, bruno, "UPDATE revisao_item SET decisao = 'MANTER', decidida_por = $2 WHERE id = $1", [item, bruno]);
    const encerrando = await app.connect();
    try {
      await encerrando.query("BEGIN");
      await encerrando.query("SELECT set_config('app.org_id', $1, true), set_config('app.operador_id', $2, true)", [org, ana]);
      await encerrando.query("SELECT revisao_encerrar($1)", [revisao]);
      // Outro ADMIN tenta trocar a decisão antes do commit do encerramento: fica esperando a trava.
      const troca = na(app, org, bruno, "UPDATE revisao_item SET decisao = 'REVOGAR', justificativa = 'mudei de ideia', decidida_por = $2 WHERE id = $1", [item, bruno]);
      await new Promise((r) => setTimeout(r, 300));
      await encerrando.query("COMMIT");
      await expect(troca).rejects.toThrow(/revisão encerrada/);
    } finally {
      encerrando.release();
    }
    const [{ decisao } = { decisao: "" }] = await na<{ decisao: string }>(app, org, leitor, "SELECT decisao FROM revisao_item WHERE id = $1", [item]);
    expect(decisao).toBe("MANTER");
  });
});
