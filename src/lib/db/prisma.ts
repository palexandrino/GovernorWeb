/**
 * Acesso ao banco com isolamento por organização.
 *
 * Regra: código de aplicação NUNCA usa o cliente base diretamente para ler ou gravar
 * dados de organização. Tudo passa por `comOrganizacao`, que abre uma transação e
 * define o contexto (`app.org_id` e `app.operador_id`) só para ela. Sem esse contexto,
 * as políticas de RLS do PostgreSQL não devolvem nenhuma linha.
 */
import "server-only";
import { z } from "zod";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";
import { log } from "@/lib/log";
import { SQL_TIPO_TABELA, sqlConfigurarSessao, sqlLinhas, type LinhaAuditoria } from "@/lib/ancora/cadeia";

const globalParaPrisma = globalThis as unknown as { prismaClientes?: Map<string, PrismaClient> };

function criarCliente(url: string): PrismaClient {
  // Sessão sempre em UTC: o adapter descarta o offset ao ler timestamptz, então um
  // servidor com outro fuso padrão deslocaria as datas geradas pelo banco (now()).
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url, options: "-c TimeZone=UTC" }) });
}

/**
 * Cliente base, criado no primeiro uso (e não ao importar o módulo): o `next build`
 * importa as rotas para coletar metadados e não tem DATABASE_URL.
 * Uso restrito a este módulo e ao login (função SECURITY DEFINER).
 *
 * A web e o coletor rodam em processos separados, cada um com a própria DATABASE_URL
 * (roles governorweb_app e governorweb_coletor, issue #52). O cliente é escolhido pela URL
 * vigente para que os testes de banco exercitem as duas roles no mesmo processo.
 */
function base(): PrismaClient {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL não configurada.");
  globalParaPrisma.prismaClientes ??= new Map();
  let cliente = globalParaPrisma.prismaClientes.get(url);
  if (!cliente) {
    cliente = criarCliente(url);
    globalParaPrisma.prismaClientes.set(url, cliente);
  }
  return cliente;
}

/** Role com que este processo fala com o banco (o coletor confere na partida). */
export async function roleDoBanco(): Promise<string> {
  const [l] = await base().$queryRaw<{ role: string }[]>`SELECT current_user::text AS role`;
  return l?.role ?? "";
}

const esquemaContexto = z.object({
  organizacaoId: z.uuid(),
  operadorId: z.uuid(),
});

export type ContextoOrganizacao = z.infer<typeof esquemaContexto>;
export type TransacaoOrganizacao = Prisma.TransactionClient;

/**
 * Executa `fn` numa transação presa à organização e ao operador informados.
 * O contexto é validado antes de chegar ao banco; `set_config(..., true)` vale
 * só até o fim da transação, então não vaza para outra requisição do pool.
 */
export async function comOrganizacao<T>(
  contexto: ContextoOrganizacao,
  fn: (tx: TransacaoOrganizacao) => Promise<T>,
  opcoes: { timeoutMs?: number } = {},
): Promise<T> {
  const { organizacaoId, operadorId } = esquemaContexto.parse(contexto);
  // Telas usam o limite padrão; a gravação de uma coleta pede mais tempo explicitamente.
  const timeout = Math.min(Math.max(opcoes.timeoutMs ?? 5_000, 1_000), 600_000);

  return base().$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${organizacaoId}, true), set_config('app.operador_id', ${operadorId}, true)`;
      return fn(tx);
    },
    { timeout, maxWait: 10_000 },
  );
}

/**
 * Contexto de uma organização sem operador: só para a API de métricas, depois que o token foi
 * resolvido pelo banco. Atenção: no banco, este contexto alcança o que a RLS libera só pela
 * organização (inclusive membros, pessoas e contas). A promessa "só agregados" é garantida pelo
 * código que roda aqui (calcularMetricas), não por policy própria; por isso a função só aceita a
 * organização vinda de um token resolvido (`exigirToken`).
 */
export async function comOrganizacaoDeToken<T>(acesso: { ok: true; organizacaoId: string; tokenId: string }, fn: (tx: TransacaoOrganizacao) => Promise<T>, opcoes: { timeoutMs?: number } = {}): Promise<T> {
  const organizacaoId = acesso.organizacaoId;
  const org = z.uuid().parse(organizacaoId);
  return base().$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${org}, true)`;
      return fn(tx);
    },
    { timeout: Math.min(Math.max(opcoes.timeoutMs ?? 15_000, 1_000), 60_000), maxWait: 10_000 },
  );
}

/**
 * Contexto de uma organização sem operador, só para a entrega de alertas no laço do coletor (a
 * organização vem de `alerta_organizacoes_pendentes()`). A role do coletor só alcança a fila de
 * alertas com esse contexto; nada roda em nome de pessoa.
 */
export async function comOrganizacaoDoColetor<T>(organizacaoId: string, fn: (tx: TransacaoOrganizacao) => Promise<T>): Promise<T> {
  const org = z.uuid().parse(organizacaoId);
  return base().$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${org}, true)`;
      return fn(tx);
    },
    { timeout: 15_000, maxWait: 10_000 },
  );
}

/** Organizações com alerta pendente vencido nos canais informados (função do banco; só o coletor executa). */
export async function organizacoesComAlertaPendente(canais: readonly string[]): Promise<string[]> {
  if (canais.length === 0) return [];
  const linhas = await base().$queryRaw<{ organizacao_id: string }[]>`SELECT organizacao_id FROM alerta_organizacoes_pendentes(${[...canais]}::text[]) AS organizacao_id`;
  return linhas.map((l) => l.organizacao_id);
}

/** Token de API (pelo hash) → organização. Nulo se não existe, foi revogado, venceu ou o criador deixou de ser ADMIN. */
export async function resolverTokenApi(hash: Uint8Array): Promise<{ tokenId: string; organizacaoId: string; prefixo: string } | null> {
  const [l] = await base().$queryRaw<{ token_id: string; organizacao_id: string; prefixo: string }[]>`
    SELECT token_id, organizacao_id, prefixo FROM token_api_resolver(${Buffer.from(hash)}::bytea)`;
  return l ? { tokenId: l.token_id, organizacaoId: l.organizacao_id, prefixo: l.prefixo } : null;
}

/**
 * Próxima coleta da fila (de qualquer organização). Devolve só identificadores;
 * o coletor lê e grava os dados depois, dentro de `comOrganizacao`.
 */
export async function reivindicarColeta(): Promise<{ coletaId: string; organizacaoId: string; conectorId: string; operadorId: string; tentativa: number } | null> {
  const linhas = await base().$queryRaw<{ coleta_id: string | null; organizacao_id: string; conector_id: string; operador_id: string; tentativa: number }[]>`
    SELECT coleta_id, organizacao_id, conector_id, operador_id, tentativa FROM coleta_reivindicar()`;
  const l = linhas[0];
  if (!l?.coleta_id) return null;
  return { coletaId: l.coleta_id, organizacaoId: l.organizacao_id, conectorId: l.conector_id, operadorId: l.operador_id, tentativa: l.tentativa };
}

/** Cria as coletas agendadas que venceram (chamado pelo coletor). Devolve quantas criou. */
export async function agendarColetasVencidas(): Promise<number> {
  const [linha] = await base().$queryRaw<{ criadas: number }[]>`SELECT coleta_agendar_vencidas() AS criadas`;
  return Number(linha?.criadas ?? 0);
}

/** Apaga coletas encerradas há mais de 180 dias (chamado pelo coletor junto com a retenção). */
export async function aplicarRetencaoColetas(): Promise<number> {
  const [linha] = await base().$queryRaw<{ apagadas: number }[]>`SELECT coleta_aplicar_retencao() AS apagadas`;
  return Number(linha?.apagadas ?? 0);
}

/** Cabeça atual da cadeia de auditoria de cada organização (função do banco; ver ancora/exportar.ts). */
export async function cabecasAuditoria(): Promise<{ organizacaoId: string; seq: bigint; hash: Uint8Array; cabecaEm: Date }[]> {
  const linhas = await base().$queryRaw<{ organizacao_id: string; seq: bigint; hash: Uint8Array; cabeca_em: Date }[]>`
    SELECT organizacao_id, seq, hash, cabeca_em FROM auditoria_cabecas()`;
  return linhas.map((l) => ({ organizacaoId: l.organizacao_id, seq: BigInt(l.seq), hash: l.hash, cabecaEm: l.cabeca_em }));
}

/** Registra que a cabeça foi gravada fora do banco, no contexto da organização. O banco confere que a cabeça existe. */
export async function registrarAncoraAuditoria(organizacaoId: string, seq: bigint, hash: Uint8Array, destinos: string[]): Promise<void> {
  const org = z.uuid().parse(organizacaoId);
  await base().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.org_id', ${org}, true)`;
    await tx.$executeRaw`SELECT auditoria_ancora_registrar(${org}::uuid, ${seq}::bigint, ${Buffer.from(hash)}::bytea, ${destinos}::text[])`;
  });
}

/** Tipo de registro_auditoria em pg_class ('r' = tabela comum; a dona poderia trocar por uma view). */
export async function tipoTabelaAuditoria(): Promise<string | null> {
  const [l] = await base().$queryRaw<{ tipo: string }[]>(SQL_TIPO_TABELA);
  return l?.tipo ?? null;
}

/**
 * Registros brutos da trilha (para recalcular a cadeia fora do banco), em transação só leitura,
 * com search_path só no pg_catalog: nenhuma função do schema da aplicação participa (achado C1).
 */
export async function lerLinhasAuditoria(organizacaoId: string, depoisDe: bigint, limite: number): Promise<LinhaAuditoria[]> {
  const org = z.uuid().parse(organizacaoId);
  return base().$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$queryRaw(sqlConfigurarSessao(org));
    return tx.$queryRaw<LinhaAuditoria[]>(sqlLinhas(org, depoisDe, limite));
  });
}

/** Última sequência da trilha de uma organização, lida pela role de quem chama (testemunha da web). */
export async function cabecaAuditoriaDaOrganizacao(organizacaoId: string): Promise<bigint | null> {
  const org = z.uuid().parse(organizacaoId);
  return base().$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SELECT set_config('app.org_id', ${org}, true)`;
    const [l] = await tx.$queryRaw<{ seq: bigint | null }[]>`SELECT max(seq) AS seq FROM registro_auditoria WHERE organizacao_id = ${org}::uuid`;
    return l?.seq === null || l?.seq === undefined ? null : BigInt(l.seq);
  });
}

/** Heartbeat do coletor (issue #35): a tela mostra se há coletor vivo. */
export async function registrarHeartbeat(instancia: string, versao: string): Promise<void> {
  await base().$executeRaw`SELECT coletor_heartbeat(${instancia}, ${versao})`;
}

/** Retenção da timeline em todas as organizações (agendada pelo coletor). */
export async function aplicarRetencaoGeral(): Promise<number> {
  const [linha] = await base().$queryRaw<{ apagados: bigint }[]>`SELECT evento_aplicar_retencao_todas() AS apagados`;
  return Number(linha?.apagados ?? 0n);
}

/**
 * Contexto só do operador (sem organização ativa). Serve para listar as
 * organizações de que ele é membro, logo depois do login.
 */
export async function comOperador<T>(operadorId: string, fn: (tx: TransacaoOrganizacao) => Promise<T>): Promise<T> {
  const id = z.uuid().parse(operadorId);
  return base().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.operador_id', ${id}, true)`;
    return fn(tx);
  });
}

/** Registra o login e devolve o id do operador. Único acesso a `operador` sem contexto. */
export async function registrarLoginOperador(dados: {
  provedor: "ENTRA" | "GOOGLE";
  sujeito: string;
  email: string;
  nome: string;
}): Promise<string> {
  const entrada = z
    .object({
      provedor: z.enum(["ENTRA", "GOOGLE"]),
      sujeito: z.string().min(1).max(255),
      // Entra nem sempre traz a claim `email`; o fallback é o UPN. Não é usado para autorização.
      email: z.string().trim().min(3).max(320),
      nome: z.string().max(200),
    })
    .parse(dados);

  const linhas = await base().$queryRaw<{ id: string }[]>`
    SELECT operador_registrar_login(${entrada.provedor}, ${entrada.sujeito}, ${entrada.email}, ${entrada.nome}) AS id`;
  const id = linhas[0]?.id;
  if (!id) throw new Error("Falha ao registrar o login do operador.");
  return id;
}

export type TipoEventoSeguranca =
  | "LOGIN"
  | "LOGIN_NEGADO"
  | "LOGOUT"
  | "TOTP_CONFIGURACAO_INICIADA"
  | "TOTP_ATIVADO"
  | "TOTP_VALIDADO"
  | "TOTP_FALHOU"
  | "TOTP_BLOQUEADO"
  | "SESSAO_EXPIRADA"
  | "SESSAO_REVOGADA";

/**
 * Grava um evento de segurança da plataforma (login, MFA, sessão).
 * Nunca lança: uma falha de log não pode derrubar o login, mas fica registrada no log da aplicação.
 */
export async function registrarEventoSeguranca(evento: {
  tipo: TipoEventoSeguranca;
  operadorId: string | null;
  provedor?: "ENTRA" | "GOOGLE";
  detalhes?: Record<string, string | number | boolean | null>;
}): Promise<void> {
  try {
    const operadorId = evento.operadorId === null ? null : z.uuid().parse(evento.operadorId);
    await base().$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.operador_id', ${operadorId ?? ""}, true)`;
      await tx.$executeRaw`
        INSERT INTO evento_seguranca (tipo, operador_id, provedor, detalhes)
        VALUES (${evento.tipo}, ${operadorId}::uuid, ${evento.provedor ?? null}, ${JSON.stringify(evento.detalhes ?? {})}::jsonb)`;
    });
  } catch (erro) {
    // Só o nome do erro: a mensagem do driver pode conter valores de parâmetros.
    log.erro("falha ao gravar evento de segurança", { tipo: evento.tipo, erro: erro instanceof Error ? erro.name : "desconhecido" });
  }
  log.info("evento de segurança", { tipo: evento.tipo, operadorId: evento.operadorId, provedor: evento.provedor });
}

/** Revoga todas as sessões do operador (logout em todos os dispositivos). */
export async function revogarSessoes(operadorId: string): Promise<void> {
  await comOperador(operadorId, (tx) => tx.$executeRaw`SELECT operador_revogar_sessoes()`);
}
