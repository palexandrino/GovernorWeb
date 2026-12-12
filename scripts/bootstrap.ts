/**
 * Bootstrap da primeira organização.
 *
 * Privilégio NUNCA é concedido por e-mail (atributo mutável e, em alguns provedores,
 * não verificado). O fluxo tem duas etapas:
 *
 *  1. Listar quem já fez login, para achar o seu identificador estável:
 *       npm run bootstrap -- --listar
 *  2. Criar a organização apontando o operador pelo id mostrado na etapa 1:
 *       npm run bootstrap -- --organizacao "Minha Empresa" --operador <uuid>
 *
 * Roda com a role dona (DATABASE_URL_MIGRATE), a única que pode criar organização.
 */
import "dotenv/config";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { z } from "zod";

const { values } = parseArgs({
  options: {
    listar: { type: "boolean", default: false },
    organizacao: { type: "string" },
    operador: { type: "string" },
  },
});

const url = process.env.DATABASE_URL_MIGRATE;
if (!url) {
  console.error("DATABASE_URL_MIGRATE não configurada.");
  process.exit(1);
}

const cliente = new Client({ connectionString: url });

async function listar() {
  const r = await cliente.query<{ id: string; provedor: string; nome: string; email: string; criado_em: Date }>(
    "SELECT id, provedor, nome, email, criado_em FROM operador ORDER BY criado_em DESC LIMIT 50",
  );
  if (r.rowCount === 0) {
    console.log("Nenhum operador ainda. Faça login no painel e configure o MFA antes do bootstrap.");
    return;
  }
  console.table(r.rows.map((o) => ({ id: o.id, provedor: o.provedor, nome: o.nome, email: o.email, criado: o.criado_em.toISOString() })));
}

async function criar(nomeOrganizacao: string, operadorId: string) {
  await cliente.query("BEGIN");
  try {
    const op = await cliente.query<{ nome: string; email: string; provedor: string }>(
      "SELECT nome, email, provedor FROM operador WHERE id = $1",
      [operadorId],
    );
    if (op.rowCount !== 1) throw new Error("Operador não encontrado. Use --listar para ver os ids.");

    const org = await cliente.query<{ id: string }>("INSERT INTO organizacao (nome) VALUES ($1) RETURNING id", [nomeOrganizacao]);
    const organizacaoId = org.rows[0]!.id;
    await cliente.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN')", [organizacaoId, operadorId]);
    await cliente.query("COMMIT");

    const o = op.rows[0]!;
    console.log(`Organização "${nomeOrganizacao}" criada (${organizacaoId}).`);
    console.log(`Administrador: ${o.nome} <${o.email}> via ${o.provedor} (${operadorId}). Confira se é a pessoa certa.`);
  } catch (erro) {
    await cliente.query("ROLLBACK");
    throw erro;
  }
}

async function executar() {
  try {
    await cliente.connect();
  } catch {
    // Mensagem curta: o erro do driver traz host e detalhes de rede.
    console.error("Não foi possível conectar ao banco. Confira o host, a senha da role dona e o TLS.");
    process.exitCode = 1;
    return;
  }
  try {
    if (values.listar) {
      await listar();
      return;
    }
    const entrada = z
      .object({ organizacao: z.string().trim().min(1).max(200), operador: z.uuid() })
      .safeParse(values);
    if (!entrada.success) {
      console.error('Uso:\n  npm run bootstrap -- --listar\n  npm run bootstrap -- --organizacao "Nome" --operador <uuid>');
      process.exitCode = 1;
      return;
    }
    await criar(entrada.data.organizacao, entrada.data.operador);
  } catch (erro) {
    console.error(erro instanceof Error ? erro.message : "Falha no bootstrap.");
    process.exitCode = 1;
  } finally {
    await cliente.end();
  }
}

void executar();
