/**
 * Execução de uma coleta: lê a fonte, grava o snapshot, unifica pessoas,
 * recalcula a postura e aplica a retenção da timeline.
 *
 * A leitura da fonte (rede, pode demorar) fica FORA da transação; a gravação é
 * uma transação única por coleta, presa à organização (RLS).
 */
import "server-only";
import { comOrganizacao } from "@/lib/db/prisma";
import { registrarAuditoria } from "@/lib/auditoria";
import { log } from "@/lib/log";
import { fetchSomenteLeitura } from "./http-somente-leitura";
import { ErroRequisicaoBloqueada } from "./politica-leitura";
import { credencialGoogle, credencialMicrosoft, ErroCredencial } from "./credenciais";
import { ErroToken, ESCOPO_DEVOPS, obterTokenGraph, type TokenAcesso } from "./microsoft/token";
import { criarClienteDevOps } from "./devops/cliente";
import { coletarDevOps } from "./devops/coletor";
import { criarClienteGraph, ErroGraph, ErroPermissaoGraph } from "./microsoft/graph";
import { coletarMicrosoft } from "./microsoft/coletor";
import { ESCOPOS_DISPOSITIVOS_GOOGLE, ESCOPOS_POLITICAS_GOOGLE, obterTokenGoogle } from "./google/token";
import { coletarGoogle, criarClienteGoogle, ErroGoogle, ErroPermissaoGoogle } from "./google/coletor";
import { persistirSnapshot } from "@/lib/identidade/persistir";
import { unificarPessoas } from "@/lib/identidade/unificar";
import { derivarPapeisViaGruposEntra } from "@/lib/identidade/devops-entra";
import { recalcularPostura } from "@/lib/postura/avaliar";
import { registrarDeteccoes } from "@/lib/deteccao/gravar";
import { calcularMudancas, calcularMudancasDerivadas } from "@/lib/drift/calcular";
import { capturarEstadoAnterior, capturarPapeisDerivados, registrarMudancas } from "@/lib/drift/gravar";
import type { ConfigAlertas } from "@/lib/alertas/config";
import { enfileirarAlertas, type ItemAlerta } from "@/lib/alertas/fila";
import { criarRodada, entregarAlertas, ORCAMENTO_MS } from "@/lib/alertas/entregar";
import type { Enviadores } from "@/lib/alertas/canais";
import type { EventoParaDeteccao } from "@/lib/deteccao/regras";
import type { Snapshot } from "./tipos";

export interface Coleta {
  coletaId: string;
  organizacaoId: string;
  conectorId: string;
  operadorId: string;
  /** Tentativa entregue pela fila; o encerramento só grava se ela ainda for a vigente. */
  tentativa: number;
}

/** A coleta voltou para a fila e outro processo a assumiu: este não grava nada. */
/** Coleta agendada cujo autor deixou de ser ADMIN entre o agendamento e a execução. */
export class ErroAgendamentoSuspenso extends Error {
  constructor() {
    super("agendamento suspenso: quem agendou não é mais ADMIN da organização");
    this.name = "ErroAgendamentoSuspenso";
  }
}

export class ErroColetaReassumida extends Error {
  constructor() {
    super("coleta reassumida por outro processo");
    this.name = "ErroColetaReassumida";
  }
}

export interface Dependencias {
  fetchImpl: typeof fetch;
  agora: () => Date;
  /** Alertas e integrações de saída (opcional): configuração e um enviador por canal. Sem isso, nada é enfileirado. */
  alertas?: { config: ConfigAlertas; enviadores: Enviadores } | null;
}

const padrao: Dependencias = { fetchImpl: fetchSomenteLeitura, agora: () => new Date() };

const ERROS_CONHECIDOS = [ErroToken, ErroCredencial, ErroRequisicaoBloqueada, ErroGraph, ErroPermissaoGraph, ErroGoogle, ErroPermissaoGoogle];

/** Mensagem segura para guardar e mostrar: só textos produzidos pelo próprio GovernorWeb. */
export function mensagemSegura(erro: unknown): string {
  if (ERROS_CONHECIDOS.some((Classe) => erro instanceof Classe)) return (erro as Error).message.slice(0, 500);
  return "erro interno na coleta (detalhes no log da aplicação)";
}

/** Janela de eventos: desde a última coleta (com 1 hora de sobreposição) ou os últimos 7 dias; no máximo 30. */
export function inicioDaJanela(ultimaColetaEm: Date | null, agora: Date): Date {
  const limite = agora.getTime() - 30 * 86_400_000;
  const base = ultimaColetaEm ? ultimaColetaEm.getTime() - 3_600_000 : agora.getTime() - 7 * 86_400_000;
  return new Date(Math.max(base, limite));
}

function tokenEmCache(obter: () => Promise<TokenAcesso>): () => Promise<string> {
  let atual: TokenAcesso | null = null;
  return async () => {
    if (!atual || atual.expiraEm - Date.now() < 5 * 60_000) atual = await obter();
    return atual.valor;
  };
}

async function lerFonte(
  conector: { tipo: string; identificadorExterno: string; configuracao: unknown; ultimaColetaEm: Date | null },
  deps: Dependencias,
): Promise<Snapshot> {
  const eventosDesde = inicioDaJanela(conector.ultimaColetaEm, deps.agora());
  if (conector.tipo === "MICROSOFT") {
    const credencial = credencialMicrosoft();
    const token = tokenEmCache(() => obterTokenGraph(conector.identificadorExterno, credencial, deps.fetchImpl));
    return coletarMicrosoft(criarClienteGraph({ token, fetchImpl: deps.fetchImpl }), { eventosDesde, tenantId: conector.identificadorExterno });
  }
  if (conector.tipo === "GOOGLE") {
    const admin = (conector.configuracao as { adminDelegado?: unknown } | null)?.adminDelegado;
    if (typeof admin !== "string") throw new ErroCredencial("conector Google sem o e-mail do administrador delegado");
    const credencial = credencialGoogle();
    const token = tokenEmCache(() => obterTokenGoogle(admin, credencial, deps.fetchImpl));
    const tokenDispositivos = tokenEmCache(() => obterTokenGoogle(admin, credencial, deps.fetchImpl, ESCOPOS_DISPOSITIVOS_GOOGLE));
    const tokenPoliticas = tokenEmCache(() => obterTokenGoogle(admin, credencial, deps.fetchImpl, ESCOPOS_POLITICAS_GOOGLE));
    return coletarGoogle(criarClienteGoogle({ token, fetchImpl: deps.fetchImpl }), {
      eventosDesde,
      clienteDispositivos: () => criarClienteGoogle({ token: tokenDispositivos, fetchImpl: deps.fetchImpl }),
      clientePoliticas: () => criarClienteGoogle({ token: tokenPoliticas, fetchImpl: deps.fetchImpl, base: "https://cloudidentity.googleapis.com" }),
    });
  }
  if (conector.tipo === "AZURE_DEVOPS") return coletarDevOps(clienteDevOps(conector, deps), conector.identificadorExterno, { eventosDesde });
  throw new ErroCredencial(`conector do tipo ${conector.tipo} ainda não é suportado`);
}

/** Azure DevOps: mesmo app multi-tenant (certificado), token para o recurso do DevOps. */
function clienteDevOps(conector: { identificadorExterno: string; configuracao: unknown }, deps: Dependencias) {
  const tenantId = (conector.configuracao as { tenantId?: unknown } | null)?.tenantId;
  if (typeof tenantId !== "string") throw new ErroCredencial("conector Azure DevOps sem o ID do tenant");
  const credencial = credencialMicrosoft();
  const token = tokenEmCache(() => obterTokenGraph(tenantId, credencial, deps.fetchImpl, ESCOPO_DEVOPS));
  return criarClienteDevOps({ organizacao: conector.identificadorExterno, token, fetchImpl: deps.fetchImpl });
}

/**
 * Teste de acesso (modo TESTE): obtém o token e faz UMA leitura mínima, sem paginar
 * nem gravar nada. Confirma credencial da plataforma, consentimento e escopos.
 */
async function testarAcesso(
  conector: { tipo: string; identificadorExterno: string; configuracao: unknown },
  deps: Dependencias,
): Promise<string> {
  if (conector.tipo === "MICROSOFT") {
    const credencial = credencialMicrosoft();
    const token = tokenEmCache(() => obterTokenGraph(conector.identificadorExterno, credencial, deps.fetchImpl));
    await criarClienteGraph({ token, fetchImpl: deps.fetchImpl }).obterUm("/v1.0/users?$select=id&$top=1", "usuários");
    return "token obtido e leitura de usuários permitida no tenant";
  }
  if (conector.tipo === "GOOGLE") {
    const admin = (conector.configuracao as { adminDelegado?: unknown } | null)?.adminDelegado;
    if (typeof admin !== "string") throw new ErroCredencial("conector Google sem o e-mail do administrador delegado");
    const credencial = credencialGoogle();
    const token = tokenEmCache(() => obterTokenGoogle(admin, credencial, deps.fetchImpl));
    await criarClienteGoogle({ token, fetchImpl: deps.fetchImpl }).obterUm("/admin/directory/v1/users?customer=my_customer&maxResults=1", "usuários");
    return "token obtido por delegação e leitura de usuários permitida no domínio";
  }
  if (conector.tipo === "AZURE_DEVOPS") {
    await clienteDevOps(conector, deps).obterUm("vsaex", "/_apis/userentitlements?api-version=7.1", "usuários do Azure DevOps");
    return "token obtido e leitura de usuários permitida na organização do Azure DevOps";
  }
  throw new ErroCredencial(`conector do tipo ${conector.tipo} ainda não é suportado`);
}

type Tx = Parameters<Parameters<typeof comOrganizacao>[1]>[0];

async function garantirVigente(tx: Tx, coleta: Coleta) {
  const vigente = await tx.coleta.count({ where: { id: coleta.coletaId, estado: "EXECUTANDO", tentativas: coleta.tentativa } });
  if (vigente === 0) throw new ErroColetaReassumida();
}

/** Encerra só se esta tentativa ainda for a vigente (senão desfaz a transação inteira). */
async function encerrar(tx: Tx, coleta: Coleta, data: { estado: "CONCLUIDA" | "FALHOU"; concluidaEm: Date; resumo?: object; erro: string | null }) {
  const r = await tx.coleta.updateMany({ where: { id: coleta.coletaId, estado: "EXECUTANDO", tentativas: coleta.tentativa }, data });
  if (r.count === 0) throw new ErroColetaReassumida();
}

type ConectorAutorizavel = { tipo: string; identificadorExterno: string; configuracao: unknown };

/** Identificadores que precisam estar autorizados (o mesmo que o trigger `conector_exige_autorizacao` exige). */
function identificadoresExigidos(c: ConectorAutorizavel): { tipo: string; identificador: string }[] {
  const id = c.identificadorExterno.toLowerCase();
  const config = (c.configuracao ?? {}) as Record<string, unknown>;
  if (c.tipo === "GOOGLE") {
    const admin = typeof config.adminDelegado === "string" ? config.adminDelegado.toLowerCase() : "";
    if (admin.split("@")[1] !== id) throw new ErroCredencial("administrador delegado fora do domínio autorizado");
  }
  const lista = [{ tipo: c.tipo, identificador: id }];
  if (c.tipo === "AZURE_DEVOPS") {
    const tenant = typeof config.tenantId === "string" ? config.tenantId.toLowerCase() : "";
    lista.push({ tipo: "MICROSOFT", identificador: tenant });
  }
  return lista;
}

/**
 * Autorização do operador da plataforma (T38, #42). Revogar interrompe as coletas e os testes de
 * acesso; o conector e os dados já coletados ficam como estão. Na gravação, o advisory lock é o
 * mesmo que `npm run autorizar -- --revogar` toma: a revogação não cai entre a checagem e o commit.
 */
async function exigirAutorizacaoTx(tx: Tx, organizacaoId: string, conector: ConectorAutorizavel, travar = false) {
  for (const { tipo, identificador } of identificadoresExigidos(conector)) {
    if (travar) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`autorizacao:${tipo}:${identificador}`}, 0))`;
    const n = await tx.identificadorAutorizado.count({ where: { organizacaoId, tipo, identificador } });
    if (n === 0) throw new ErroCredencial("identificador sem autorização do operador da plataforma (npm run autorizar)");
  }
}
const exigirAutorizacao = (ctx: Parameters<typeof comOrganizacao>[0], conector: ConectorAutorizavel) =>
  comOrganizacao(ctx, (tx) => exigirAutorizacaoTx(tx, ctx.organizacaoId, conector));

/**
 * Entrega os alertas pendentes da organização, depois do commit da coleta. Falha aqui não muda o
 * resultado da coleta: o alerta fica na fila para a próxima rodada.
 */
async function entregarPendentes(ctx: Parameters<typeof comOrganizacao>[0], deps: Dependencias) {
  if (!deps.alertas) return;
  try {
    // Mesmo orçamento total da entrega periódica: a coleta seguinte não espera um destino lento.
    const rodada = criarRodada();
    for (const [canal, enviar] of deps.alertas.enviadores) {
      if (!rodada.pode(canal)) continue;
      const r = await entregarAlertas((fn) => comOrganizacao(ctx, fn), ctx.organizacaoId, canal, enviar, deps.agora, Math.min(ORCAMENTO_MS, rodada.restante()));
      rodada.registrar(canal, r);
      if (r.enviados || r.falhas || r.expirados) log.info("alertas entregues", { organizacaoId: ctx.organizacaoId, canal, ...r });
    }
  } catch (erro) {
    log.erro("falha ao entregar alertas", { organizacaoId: ctx.organizacaoId, erro: erro instanceof Error ? erro.name : "desconhecido" });
  }
}

export async function executarColeta(coleta: Coleta, deps: Dependencias = padrao): Promise<"CONCLUIDA" | "FALHOU"> {
  const ctx = { organizacaoId: coleta.organizacaoId, operadorId: coleta.operadorId };
  const inicio = Date.now();
  let modo = "COMPLETA";
  let origem = "MANUAL";
  try {
    const lido = await comOrganizacao(ctx, async (tx) => ({
      conector: await tx.conector.findUniqueOrThrow({
        where: { id: coleta.conectorId },
        select: { tipo: true, identificadorExterno: true, configuracao: true, ultimaColetaEm: true },
      }),
      ...(await tx.coleta.findUniqueOrThrow({ where: { id: coleta.coletaId }, select: { modo: true, origem: true } })),
      // Coleta agendada: quem agendou ainda é ADMIN agora (a função do banco conferiu ao criar).
      autorAdmin: (await tx.membro.count({ where: { organizacaoId: coleta.organizacaoId, operadorId: coleta.operadorId, papel: "ADMIN" } })) > 0,
    }));
    origem = lido.origem;
    if (origem === "AGENDADA" && !lido.autorAdmin) throw new ErroAgendamentoSuspenso();
    const conector = lido.conector;
    await exigirAutorizacao(ctx, conector);
    modo = lido.modo;

    if (modo === "TESTE") {
      const verificado = await testarAcesso(conector, deps);
      await comOrganizacao(ctx, async (tx) => {
        await garantirVigente(tx, coleta);
        const agora = deps.agora();
        await encerrar(tx, coleta, { estado: "CONCLUIDA", concluidaEm: agora, resumo: { teste: true, verificado, duracaoSegundos: Math.round((Date.now() - inicio) / 1000) }, erro: null });
        // Teste não é coleta: não mexe no conector (estado, último erro ou última coleta).
        // O resultado fica só no histórico; assim um teste não esconde a falha de uma coleta real.
        await registrarAuditoria(tx, {
          organizacaoId: coleta.organizacaoId,
          operadorId: coleta.operadorId,
          acao: "CONECTOR_TESTADO",
          alvoTipo: "conector",
          alvoId: coleta.conectorId,
          detalhes: { resultado: "ok" },
        });
      });
      log.info("teste de acesso concluído", { coletaId: coleta.coletaId, conectorId: coleta.conectorId });
      return "CONCLUIDA";
    }

    const snapshot = await lerFonte(conector, deps);

    await comOrganizacao(
      ctx,
      async (tx) => {
        // Uma gravação por conector por vez, mesmo com dois processos na mesma coleta.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${coleta.conectorId}, 0))`;
        await garantirVigente(tx, coleta);
        // De novo na gravação: a autorização pode ter sido revogada durante a leitura da fonte.
        await exigirAutorizacaoTx(tx, coleta.organizacaoId, conector, true);
        const agora = deps.agora();
        // Drift (M8): estado de antes, lido antes de gravar o snapshot. A primeira coleta é a linha de base.
        const anterior = await capturarEstadoAnterior(tx, coleta.conectorId);
        const derivadosAntes = await capturarPapeisDerivados(tx);
        const paraDeteccao: { eventos?: EventoParaDeteccao[] } = {};
        const gravado = await persistirSnapshot(tx, coleta.organizacaoId, coleta.conectorId, snapshot, agora, paraDeteccao);
        const { conflitos, ...unificacao } = await unificarPessoas(tx, coleta.organizacaoId);
        // Depende do DevOps e do Entra juntos: roda depois da coleta de qualquer um dos dois.
        await derivarPapeisViaGruposEntra(tx, coleta.organizacaoId, agora);
        const derivadas = calcularMudancasDerivadas(derivadosAntes, await capturarPapeisDerivados(tx));
        const postura = await recalcularPostura(tx, coleta.organizacaoId, agora, new Set(conflitos));
        // Detecções (M12) sobre os eventos desta coleta, em memória (o coletor não lê a timeline).
        const deteccoes = await registrarDeteccoes(tx, coleta.organizacaoId, paraDeteccao.eventos ?? []);
        const mudancas = await registrarMudancas(tx, {
          organizacaoId: coleta.organizacaoId,
          conectorId: coleta.conectorId,
          coletaId: coleta.coletaId,
          mudancas: calcularMudancas(anterior, snapshot, { linhaDeBase: conector.ultimaColetaEm === null }),
        });
        // Roles derivadas de grupos do Entra: gravadas no conector do DevOps a que pertencem.
        for (const [conectorDevOps, lista] of derivadas) {
          const r = await registrarMudancas(tx, { organizacaoId: coleta.organizacaoId, conectorId: conectorDevOps, coletaId: coleta.coletaId, mudancas: lista });
          mudancas.gravadas.push(...r.gravadas);
          mudancas.descartadas += r.descartadas;
        }
        // Alertas na mesma transação (outbox): se a coleta falhar, nada é enfileirado.
        const itensAlerta: ItemAlerta[] = [
          ...deteccoes.gravadas.map((d) => ({ origem: "DETECCAO" as const, referenciaId: d.id, categoria: d.regra, severidade: d.severidade })),
          ...mudancas.gravadas.map((m) => ({ origem: "MUDANCA" as const, referenciaId: m.id, categoria: m.tipo, severidade: m.severidade })),
        ];
        const alertasEnfileirados = await enfileirarAlertas(tx, coleta.organizacaoId, itensAlerta, deps.alertas?.config ?? null);
        const [{ apagados } = { apagados: 0n }] = await tx.$queryRaw<{ apagados: bigint }[]>`SELECT evento_aplicar_retencao() AS apagados`;
        const resumo = {
          ...gravado,
          ...unificacao,
          conflitosUnificacao: conflitos.length,
          constatacoesAbertas: postura.abertas,
          constatacoesResolvidas: postura.resolvidas,
          deteccoesNovas: deteccoes.novas,
          mudancas: mudancas.gravadas.length,
          mudancasDescartadas: mudancas.descartadas,
          alertasEnfileirados,
          eventosExpirados: Number(apagados),
          duracaoSegundos: Math.round((Date.now() - inicio) / 1000),
          avisos: snapshot.avisos.slice(0, 10).join("; ").slice(0, 1000),
        };
        await encerrar(tx, coleta, { estado: "CONCLUIDA", concluidaEm: agora, resumo, erro: null });
        await tx.conector.update({ where: { id: coleta.conectorId }, data: { estado: "ATIVO", ultimaColetaEm: agora, ultimoErro: null } });
        await registrarAuditoria(tx, {
          organizacaoId: coleta.organizacaoId,
          operadorId: coleta.operadorId,
          acao: "COLETA_CONCLUIDA",
          alvoTipo: "conector",
          alvoId: coleta.conectorId,
          detalhes: { contas: gravado.contas, eventosNovos: gravado.eventosNovos, constatacoes: postura.abertas, deteccoes: deteccoes.novas, mudancas: mudancas.gravadas.length, origem, coletaId: coleta.coletaId },
        });
      },
      { timeoutMs: 300_000 },
    );
    log.info("coleta concluída", { coletaId: coleta.coletaId, conectorId: coleta.conectorId });
    await entregarPendentes(ctx, deps);
    return "CONCLUIDA";
  } catch (erro) {
    if (erro instanceof ErroColetaReassumida) {
      log.aviso("coleta reassumida por outro processo; resultado descartado", { coletaId: coleta.coletaId });
      return "FALHOU";
    }
    if (erro instanceof ErroAgendamentoSuspenso) {
      // Não roda nem audita em nome de quem já não é ADMIN; não marca o conector como em erro.
      log.aviso("coleta agendada suspensa: autor não é mais ADMIN", { coletaId: coleta.coletaId });
      try {
        await comOrganizacao(ctx, (tx) => encerrar(tx, coleta, { estado: "FALHOU", concluidaEm: deps.agora(), erro: erro.message }));
      } catch (erroRegistro) {
        log.erro("falha ao encerrar coleta suspensa", { coletaId: coleta.coletaId, erro: erroRegistro instanceof Error ? erroRegistro.name : "desconhecido" });
      }
      return "FALHOU";
    }
    const mensagem = mensagemSegura(erro);
    log.erro("coleta falhou", { coletaId: coleta.coletaId, erro: erro instanceof Error ? erro.name : "desconhecido", mensagem });
    try {
      await comOrganizacao(ctx, async (tx) => {
        await encerrar(tx, coleta, { estado: "FALHOU", concluidaEm: deps.agora(), erro: mensagem });
        if (modo === "TESTE") {
          await registrarAuditoria(tx, {
            organizacaoId: coleta.organizacaoId,
            operadorId: coleta.operadorId,
            acao: "CONECTOR_TESTADO",
            alvoTipo: "conector",
            alvoId: coleta.conectorId,
            detalhes: { resultado: "falha", erro: mensagem },
          });
          return;
        }
        await tx.conector.update({ where: { id: coleta.conectorId }, data: { estado: "ERRO", ultimoErro: mensagem } });
        await registrarAuditoria(tx, {
          organizacaoId: coleta.organizacaoId,
          operadorId: coleta.operadorId,
          acao: "COLETA_FALHOU",
          alvoTipo: "conector",
          alvoId: coleta.conectorId,
          detalhes: { erro: mensagem, origem, coletaId: coleta.coletaId },
        });
      });
    } catch (erroRegistro) {
      log.erro("falha ao registrar coleta com erro", { coletaId: coleta.coletaId, erro: erroRegistro instanceof Error ? erroRegistro.name : "desconhecido" });
    }
    return "FALHOU";
  }
}
