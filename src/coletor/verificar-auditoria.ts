/**
 * Verificação da cadeia de auditoria contra as âncoras externas (E1).
 *
 *   npm run auditoria:verificar -- --ancoras <arquivo-ou-pasta> [--organizacao <uuid>]
 *   npm run auditoria:verificar -- --blob [--organizacao <uuid>]
 *
 * <arquivo-ou-pasta>: JSONL do destino `arquivo`, export do Log Analytics (JSON ou JSONL) ou uma
 * pasta com as âncoras. Com --blob, lê direto do container imutável (GW_ANCORA_BLOB_URL) pela
 * identidade gerenciada: é o caminho no Azure, rodando dentro do coletor, que alcança o banco e
 * o endpoint privado do Blob:
 *   az containerapp exec -n <prefixo>-coletor --command "node_modules/.bin/tsx --conditions=react-server src/coletor/verificar-auditoria.ts --blob"
 *
 * Lê o banco com DATABASE_URL, que precisa ser a do coletor (role governorweb_coletor, issue #52):
 * a lista de organizações vem de auditoria_cabecas(), função só do coletor. Só leitura.
 *
 * A cadeia é recalculada aqui, sem função do schema da aplicação (ver src/lib/ancora/cadeia.ts).
 * --atraso-max-horas <n>: registros sem âncora externa por mais que isso são falha (padrão 3).
 *
 * Saída 0: tudo íntegro. 1: falha de integridade (detalhe na tela). 2: uso. 3: erro de execução
 * (banco ou Blob fora do ar): não diz nada sobre a integridade.
 */
import { config } from "dotenv";
config({ path: process.env.GW_ENV_FILE ?? ".env.coletor", quiet: true });
config({ quiet: true });
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { z } from "zod";
import { extrairAncoras, type DocumentoAncora } from "@/lib/ancora/documento";
import { conferirRoleColetor } from "@/lib/db/papeis";
import { ATRASO_MAXIMO_PADRAO_MS, verificarAncoras, type LeitorCadeia } from "@/lib/ancora/verificar";
import { lerAncorasDoBlob } from "@/lib/ancora/destinos";
import { SQL_TIPO_TABELA, sqlConfigurarSessao, sqlLinhas, type LinhaAuditoria } from "@/lib/ancora/cadeia";

const { values } = parseArgs({
  options: { ancoras: { type: "string" }, blob: { type: "boolean", default: false }, organizacao: { type: "string" }, "atraso-max-horas": { type: "string" } },
});

class ErroUso extends Error {}

async function arquivos(caminho: string): Promise<string[]> {
  // Caminho informado pelo operador na linha de comando: é exatamente o que ele quer ler.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  if (!(await stat(caminho)).isDirectory()) return [caminho];
  const saida: string[] = [];
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- pasta informada pelo operador
  for (const e of await readdir(caminho, { withFileTypes: true, recursive: true })) {
    if (e.isFile() && /\.(json|jsonl|ndjson)$/i.test(e.name)) saida.push(join(e.parentPath, e.name));
  }
  return saida.sort();
}

async function principal(): Promise<number> {
  if (!values.ancoras === !values.blob) throw new ErroUso("informe --ancoras <arquivo-ou-pasta> ou --blob");
  const filtroValido = z.uuid().safeParse(values.organizacao?.toLowerCase());
  if (values.organizacao && !filtroValido.success) throw new ErroUso("--organizacao precisa ser um UUID");
  const filtro = values.organizacao ? (filtroValido.data as string) : null;
  const horas = values["atraso-max-horas"] === undefined ? null : Number(values["atraso-max-horas"]);
  if (horas !== null && !(horas > 0 && horas <= 24 * 365)) throw new ErroUso("--atraso-max-horas precisa ser um número positivo");

  let ancoras: DocumentoAncora[] = [];
  let invalidas = 0;
  const textos: string[] = [];
  const anomalias: string[] = [];
  if (values.blob) {
    if (!process.env.GW_ANCORA_BLOB_URL) throw new ErroUso("GW_ANCORA_BLOB_URL não configurada");
    const leitura = await lerAncorasDoBlob(process.env.GW_ANCORA_BLOB_URL, { clientId: process.env.GW_AZURE_CLIENT_ID || undefined, ...(filtro ? { prefixo: `${filtro}/` } : {}) });
    ancoras.push(...leitura.ancoras);
    anomalias.push(...leitura.anomalias);
  } else {
    for (const f of await arquivos(values.ancoras as string)) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- arquivo listado da pasta informada
      textos.push(await readFile(f, "utf8"));
    }
  }
  for (const t of textos) {
    const r = extrairAncoras(t);
    ancoras.push(...r.ancoras);
    invalidas += r.invalidas;
  }
  if (filtro) ancoras = ancoras.filter((a) => a.organizacaoId === filtro);

  const cliente = new Client({ connectionString: process.env.DATABASE_URL, options: "-c TimeZone=UTC" });
  await cliente.connect();
  conferirRoleColetor((await cliente.query<{ r: string }>("SELECT current_user::text AS r")).rows[0]?.r ?? "");
  try {
    const leitor: LeitorCadeia = {
      async tipoTabela() {
        const r = await cliente.query<{ tipo: string }>({ text: SQL_TIPO_TABELA.text, values: SQL_TIPO_TABELA.values });
        return r.rows[0]?.tipo ?? null;
      },
      async linhas(org, depoisDe, limite) {
        await cliente.query("BEGIN READ ONLY");
        try {
          const conf = sqlConfigurarSessao(org);
          await cliente.query({ text: conf.text, values: conf.values });
          const q = sqlLinhas(org, depoisDe, limite);
          return (await cliente.query<LinhaAuditoria>({ text: q.text, values: q.values })).rows;
        } finally {
          await cliente.query("ROLLBACK");
        }
      },
      async cabecas() {
        // Função do banco: só amplia a lista de organizações a conferir (a dona poderia omitir uma).
        const r = await cliente.query<{ o: string; s: string }>("SELECT organizacao_id::text AS o, seq::text AS s FROM public.auditoria_cabecas()");
        return r.rows.map((l) => ({ organizacaoId: l.o, seq: BigInt(l.s) }));
      },
    };
    const { resultados, problemasGerais } = await verificarAncoras(ancoras, leitor, {
      somente: filtro,
      atrasoMaximoMs: horas === null ? ATRASO_MAXIMO_PADRAO_MS : horas * 3_600_000,
    });
    const gerais = [...problemasGerais, ...anomalias];
    for (const p of gerais) console.log(`FALHA ${p}`);
    for (const r of resultados) {
      console.log(`${r.integra ? "OK   " : "FALHA"} ${r.organizacaoId}  ${r.registros} registro(s) conferido(s), ${r.ancoras} âncora(s), ancorado até a sequência ${r.maiorSeqAncorada ?? "—"}`);
      for (const p of r.problemas) console.log(`      - ${p}`);
    }
    if (resultados.length === 0) console.log(filtro ? `FALHA a organização ${filtro} não tem registros nem âncoras visíveis.` : "Nenhuma organização com registros ou âncoras.");
    if (filtro && resultados.length === 0) return 1;
    if (invalidas > 0) console.log(`FALHA ${invalidas} âncora(s) malformada(s).`);
    return resultados.every((r) => r.integra) && gerais.length === 0 && invalidas === 0 ? 0 : 1;
  } finally {
    await cliente.end();
  }
}

principal().then(
  (codigo) => process.exit(codigo),
  (erro) => {
    if (erro instanceof ErroUso) {
      console.error(`Uso: npm run auditoria:verificar -- --ancoras <arquivo-ou-pasta> | --blob [--organizacao <uuid>] [--atraso-max-horas <n>]\n${erro.message}`);
      process.exit(2);
    }
    console.error(`Erro de execução (nada a concluir sobre a integridade): ${erro instanceof Error ? erro.message : "erro desconhecido"}`);
    process.exit(3);
  },
);
