/**
 * Autorização de identificadores externos por organização (issue #42, ameaça T38).
 *
 * Só o operador da plataforma, com a role dona (DATABASE_URL_MIGRATE), decide qual organização
 * pode cadastrar qual tenant, domínio Google ou organização do Azure DevOps. O ADMIN de uma
 * organização não tem esse poder pelo painel: sem autorização, o banco recusa o conector.
 *
 *   npm run autorizar -- --listar [--organizacao <uuid>]
 *   npm run autorizar -- --organizacao <uuid> --tipo MICROSOFT --identificador <tenant-id> --por "Nome" [--motivo "contrato X"]
 *   npm run autorizar -- --revogar --tipo MICROSOFT --identificador <tenant-id> --por "Nome"
 *
 * Revogar não apaga o conector nem os dados já coletados: as próximas coletas e testes de acesso
 * falham por falta de autorização. Toda autorização e revogação entra na trilha de auditoria da
 * organização afetada.
 */
import "dotenv/config";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { z } from "zod";
import { normalizarIdentificador, TIPOS_IDENTIFICADOR } from "@/lib/conectores/identificador";

const { values } = parseArgs({
  options: {
    listar: { type: "boolean", default: false },
    revogar: { type: "boolean", default: false },
    organizacao: { type: "string" },
    tipo: { type: "string" },
    identificador: { type: "string" },
    por: { type: "string" },
    motivo: { type: "string" },
  },
});

const USO = [
  "Uso:",
  "  npm run autorizar -- --listar [--organizacao <uuid>]",
  '  npm run autorizar -- --organizacao <uuid> --tipo MICROSOFT|GOOGLE|AZURE_DEVOPS --identificador <id> --por "Nome" [--motivo "..."]',
  '  npm run autorizar -- --revogar --tipo <tipo> --identificador <id> --por "Nome"',
].join("\n");

const url = process.env.DATABASE_URL_MIGRATE;
if (!url) {
  console.error("DATABASE_URL_MIGRATE não configurada (o script usa a role dona).");
  process.exit(1);
}
const cliente = new Client({ connectionString: url });

// UUID em qualquer versão (o z.uuid() do zod 4 recusa ids fora do padrão RFC).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const quem = z.string().trim().min(1).max(200);

/** Auditoria na organização afetada (a política de inserção exige o contexto da organização). */
async function auditar(organizacaoId: string, acao: string, tipo: string, id: string, por: string, motivo?: string) {
  await cliente.query("SELECT set_config('app.org_id', $1, true)", [organizacaoId]);
  await cliente.query(
    `INSERT INTO registro_auditoria (organizacao_id, operador_id, acao, alvo_tipo, alvo_id, detalhes, seq, criado_em, hash_anterior, hash)
     VALUES ($1, NULL, $2, 'IDENTIFICADOR_EXTERNO', $3, $4::jsonb, 0, now(), '\\x'::bytea, '\\x'::bytea)`,
    [organizacaoId, acao, `${tipo}:${id}`, JSON.stringify({ tipo, por, ...(motivo ? { motivo } : {}), origem: "operador da plataforma" })],
  );
}

async function listar(organizacao?: string) {
  const r = await cliente.query<{ organizacao: string; nome: string; tipo: string; identificador: string; autorizado_por: string; autorizado_em: Date }>(
    `SELECT a.organizacao_id AS organizacao, o.nome, a.tipo, a.identificador, a.autorizado_por, a.autorizado_em
       FROM identificador_autorizado a JOIN organizacao o ON o.id = a.organizacao_id
      WHERE $1::uuid IS NULL OR a.organizacao_id = $1::uuid
      ORDER BY o.nome, a.tipo, a.identificador`,
    [organizacao ?? null],
  );
  if (r.rowCount === 0) console.log("Nenhuma autorização.");
  else console.table(r.rows.map((x) => ({ ...x, autorizado_em: x.autorizado_em.toISOString() })));
}

async function autorizar(organizacaoId: string, tipo: string, id: string, por: string, motivo?: string) {
  await cliente.query("BEGIN");
  try {
    const org = await cliente.query<{ nome: string }>("SELECT nome FROM organizacao WHERE id = $1", [organizacaoId]);
    if (org.rowCount !== 1) throw new Error("Organização não encontrada.");
    const existente = await cliente.query<{ organizacao_id: string }>("SELECT organizacao_id FROM identificador_autorizado WHERE tipo = $1 AND identificador = $2", [tipo, id]);
    if (existente.rowCount) {
      throw new Error(
        existente.rows[0]!.organizacao_id === organizacaoId
          ? "Já autorizado para esta organização."
          : "Este identificador já está autorizado para OUTRA organização. Revogue lá antes, se a mudança for legítima.",
      );
    }
    await cliente.query("INSERT INTO identificador_autorizado (organizacao_id, tipo, identificador, autorizado_por, motivo) VALUES ($1, $2, $3, $4, $5)", [
      organizacaoId,
      tipo,
      id,
      por,
      motivo ?? null,
    ]);
    await auditar(organizacaoId, "IDENTIFICADOR_AUTORIZADO", tipo, id, por, motivo);
    await cliente.query("COMMIT");
    console.log(`Autorizado: ${tipo} ${id} para "${org.rows[0]!.nome}" (${organizacaoId}).`);
  } catch (erro) {
    await cliente.query("ROLLBACK");
    throw erro;
  }
}

async function revogar(tipo: string, id: string, por: string, motivo?: string) {
  await cliente.query("BEGIN");
  try {
    // Mesmo lock que a gravação da coleta toma: a revogação espera uma gravação em curso terminar,
    // e nenhuma gravação começa com a autorização já revogada.
    await cliente.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`autorizacao:${tipo}:${id}`]);
    const r = await cliente.query<{ organizacao_id: string }>("DELETE FROM identificador_autorizado WHERE tipo = $1 AND identificador = $2 RETURNING organizacao_id", [tipo, id]);
    if (r.rowCount !== 1) throw new Error("Autorização não encontrada.");
    await auditar(r.rows[0]!.organizacao_id, "IDENTIFICADOR_REVOGADO", tipo, id, por, motivo);
    await cliente.query("COMMIT");
    console.log(`Revogado: ${tipo} ${id}. As próximas coletas desse conector vão falhar por falta de autorização.`);
    console.log("Para transferir a outra organização: o ADMIN da organização anterior remove o conector no painel; depois autorize a nova.");
    if (tipo === "MICROSOFT") console.log("Conectores Azure DevOps que usam este tenant também param de coletar.");
  } catch (erro) {
    await cliente.query("ROLLBACK");
    throw erro;
  }
}

async function executar() {
  try {
    await cliente.connect();
  } catch {
    console.error("Não foi possível conectar ao banco. Confira o host, a senha da role dona e o TLS.");
    process.exitCode = 1;
    return;
  }
  try {
    if (values.listar) {
      if (values.organizacao !== undefined && !UUID.test(values.organizacao)) throw new Error("--organizacao precisa ser o UUID da organização.");
      await listar(values.organizacao);
      return;
    }
    const tipo = z.enum(TIPOS_IDENTIFICADOR).safeParse(values.tipo);
    if (!tipo.success) throw new Error(`--tipo precisa ser ${TIPOS_IDENTIFICADOR.join(", ")}.\n\n${USO}`);
    const id = normalizarIdentificador(tipo.data, values.identificador ?? "");
    if (!id.ok) throw new Error(`--identificador inválido: ${id.erro}`);
    const por = quem.safeParse(values.por);
    if (!por.success) throw new Error(`--por é obrigatório (quem está autorizando, até 200 caracteres).\n\n${USO}`);
    const motivo = z.string().trim().max(500).optional().safeParse(values.motivo);
    if (!motivo.success) throw new Error("--motivo tem no máximo 500 caracteres.");
    if (values.revogar) {
      await revogar(tipo.data, id.valor, por.data, motivo.data);
      return;
    }
    if (values.organizacao === undefined || !UUID.test(values.organizacao)) throw new Error(`--organizacao precisa ser o UUID da organização.\n\n${USO}`);
    await autorizar(values.organizacao, tipo.data, id.valor, por.data, motivo.data);
  } catch (erro) {
    console.error(erro instanceof Error ? erro.message : "Falha na autorização.");
    process.exitCode = 1;
  } finally {
    await cliente.end();
  }
}

void executar();
