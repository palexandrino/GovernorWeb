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

const globalParaPrisma = globalThis as unknown as { prismaBase?: PrismaClient };

function criarCliente(): PrismaClient {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL não configurada.");
  // Sessão sempre em UTC: o adapter descarta o offset ao ler timestamptz, então um
  // servidor com outro fuso padrão deslocaria as datas geradas pelo banco (now()).
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url, options: "-c TimeZone=UTC" }) });
}

/**
 * Cliente base, criado no primeiro uso (e não ao importar o módulo): o `next build`
 * importa as rotas para coletar metadados e não tem DATABASE_URL.
 * Uso restrito a este módulo e ao login (função SECURITY DEFINER).
 */
function base(): PrismaClient {
  globalParaPrisma.prismaBase ??= criarCliente();
  return globalParaPrisma.prismaBase;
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
