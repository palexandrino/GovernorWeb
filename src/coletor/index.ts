/**
 * Processo coletor (separado da aplicação web).
 *
 * Pega a próxima coleta da fila, executa e volta a procurar. Sem fila nova a cada
 * N segundos, dorme. Uma coleta por vez por processo; para paralelizar, suba mais
 * processos (a fila usa FOR UPDATE SKIP LOCKED e nunca entrega a mesma coleta a dois).
 *
 *   npm run coletor   (lê .env.coletor; veja coletor.env.example)
 */
import { config } from "dotenv";
// .env.coletor primeiro (chaves dos tenants, só do coletor); .env completa o que faltar no desenvolvimento.
config({ path: process.env.GW_ENV_FILE ?? ".env.coletor", quiet: true });
config({ quiet: true });
import { hostname } from "node:os";
import { agendarColetasVencidas, aplicarRetencaoColetas, aplicarRetencaoGeral, comOrganizacaoDoColetor, organizacoesComAlertaPendente, registrarHeartbeat, reivindicarColeta, roleDoBanco } from "@/lib/db/prisma";
import { HEARTBEAT_MS } from "@/lib/coleta/operacao";
import { executarColeta } from "@/lib/coleta/executar";
import { Ancorador } from "@/lib/ancora/exportar";
import { destinosDoAmbiente, ErroAncora, lerAncorasDoBlob } from "@/lib/ancora/destinos";
import { log } from "@/lib/log";
import { conferirRoleColetor, ErroRoleColetor } from "@/lib/db/papeis";
import { descreverCanais, ErroConfigAlertas, lerConfigAlertas, type ConfigAlertas } from "@/lib/alertas/config";
import { criarRodada, entregarAlertas, ORCAMENTO_MS } from "@/lib/alertas/entregar";
import { criarEnviadores, type Enviadores } from "@/lib/alertas/canais";
import { fetchSomenteLeitura } from "@/lib/coleta/http-somente-leitura";

const INTERVALO_MS = Math.max(Number(process.env.GW_COLETOR_INTERVALO_MS ?? 15_000), 2_000);
// Retenção da timeline (LGPD) em todas as organizações, mesmo sem coleta nova.
const RETENCAO_MS = Math.max(Number(process.env.GW_RETENCAO_INTERVALO_MS ?? 3_600_000), 60_000);
// Coletas agendadas: confere a cada minuto o que venceu (o menor intervalo é 1 hora).
const AGENDAMENTO_MS = Math.max(Number(process.env.GW_AGENDAMENTO_INTERVALO_MS ?? 60_000), 10_000);
// Âncora externa da cadeia de auditoria (E1): cabeça de cada organização para fora do banco.
const ANCORA_MS = Math.max(Number(process.env.GW_ANCORA_INTERVALO_MS ?? 3_600_000), 60_000);
let encerrar = false;
let ultimaAncora = 0;
let ancorador: Ancorador | null = null;
let ultimaRetencao = 0;
let ultimoAgendamento = 0;
let ultimaEntrega = 0;
// Entrega de alertas pendentes fora da coleta (padrão 1 minuto).
const ENTREGA_MS = 60_000;
let ultimoHeartbeat = 0;
// Identifica a instância (host e processo); a tela nunca mostra esse nome.
const INSTANCIA = `${hostname()}:${process.pid}`.slice(0, 120);
const VERSAO = process.env.npm_package_version ?? "";

async function heartbeatSeVencido() {
  if (Date.now() - ultimoHeartbeat < HEARTBEAT_MS) return;
  ultimoHeartbeat = Date.now();
  try {
    await registrarHeartbeat(INSTANCIA, VERSAO);
  } catch (erro) {
    log.erro("falha no heartbeat", { erro: erro instanceof Error ? erro.name : "desconhecido" });
  }
}

async function retencaoSeVencida() {
  if (Date.now() - ultimaRetencao < RETENCAO_MS) return;
  ultimaRetencao = Date.now();
  try {
    const apagados = await aplicarRetencaoGeral();
    const coletasApagadas = await aplicarRetencaoColetas();
    log.info("retenção aplicada", { eventosApagados: apagados, coletasApagadas });
  } catch (erro) {
    log.erro("falha na retenção", { erro: erro instanceof Error ? erro.name : "desconhecido" });
  }
}

type AlertasDoColetor = { config: ConfigAlertas; enviadores: Enviadores } | null;

/**
 * Entrega dos alertas pendentes de todas as organizações, independente de coleta: uma coleta que
 * falha (credencial revogada pelo atacante, por exemplo) ou um agendamento de 24 h não seguram o
 * alerta nem a nova tentativa.
 */
async function entregaSeVencida(alertas: AlertasDoColetor) {
  if (!alertas || Date.now() - ultimaEntrega < ENTREGA_MS) return;
  ultimaEntrega = Date.now();
  try {
    // Orçamento total e disjuntor por canal valendo para todas as organizações da rodada.
    const rodada = criarRodada();
    for (const organizacaoId of await organizacoesComAlertaPendente([...alertas.enviadores.keys()])) {
      for (const [canal, enviar] of alertas.enviadores) {
        if (encerrar || !rodada.pode(canal)) continue;
        const r = await entregarAlertas((fn) => comOrganizacaoDoColetor(organizacaoId, fn), organizacaoId, canal, enviar, undefined, Math.min(ORCAMENTO_MS, rodada.restante()));
        rodada.registrar(canal, r);
        if (r.enviados || r.falhas || r.expirados) log.info("alertas entregues", { organizacaoId, canal, ...r });
      }
      if (encerrar || rodada.restante() <= 0) break;
    }
    if (rodada.suspensos().length) log.info("canais sem resposta nesta rodada", { canais: rodada.suspensos() });
  } catch (erro) {
    log.erro("falha na entrega de alertas", { erro: erro instanceof Error ? erro.name : "desconhecido" });
  }
}

async function agendamentoSeVencido() {
  if (Date.now() - ultimoAgendamento < AGENDAMENTO_MS) return;
  ultimoAgendamento = Date.now();
  try {
    const criadas = await agendarColetasVencidas();
    if (criadas > 0) log.info("coletas agendadas na fila", { criadas });
  } catch (erro) {
    log.erro("falha no agendamento", { erro: erro instanceof Error ? erro.name : "desconhecido" });
  }
}

async function ancoraSeVencida() {
  if (Date.now() - ultimaAncora < ANCORA_MS) return;
  ultimaAncora = Date.now();
  try {
    if (!ancorador) return;
    const r = await ancorador.rodada();
    if (r.exportadas > 0 || r.falhas > 0 || r.divergencias > 0) log.info("rodada de âncoras de auditoria", { ...r });
  } catch (erro) {
    log.erro("falha na âncora de auditoria", { erro: erro instanceof Error ? erro.name : "desconhecido" });
  }
}

/** Últimas âncoras no Blob: base da conferência de continuidade depois de um reinício. */
async function carregarUltimasAncoras(a: Ancorador) {
  const url = process.env.GW_ANCORA_BLOB_URL;
  if (!url || !(process.env.GW_ANCORA_DESTINOS ?? "").split(",").map((d) => d.trim()).includes("blob")) return;
  try {
    const leitura = await lerAncorasDoBlob(url, { clientId: process.env.GW_AZURE_CLIENT_ID || undefined });
    for (const anomalia of leitura.anomalias.slice(0, 50)) log.erro("anomalia no armazenamento da âncora de auditoria", { motivo: anomalia });
    // Todas as âncoras externas: a primeira rodada confere cada uma contra a cadeia recalculada.
    a.carregar(leitura.ancoras);
    log.info("âncoras carregadas do Blob", { ancoras: leitura.ancoras.length, organizacoes: new Set(leitura.ancoras.map((d) => d.organizacaoId)).size });
  } catch (erro) {
    // Sem a base, a primeira rodada ainda grava; a continuidade volta a ser conferida a partir dela.
    log.erro("falha ao ler as âncoras do Blob na partida", { erro: erro instanceof Error ? erro.name : "desconhecido", ...(erro instanceof ErroAncora ? { motivo: erro.message } : {}) });
  }
}

process.on("SIGTERM", () => (encerrar = true));
process.on("SIGINT", () => (encerrar = true));

async function principal() {
  // Role própria do coletor (issue #52): com outra, recusa partir.
  conferirRoleColetor(await roleDoBanco());
  // Configuração da âncora inválida derruba a partida: melhor do que rodar sem âncora sem ninguém saber.
  const destinosAncora = destinosDoAmbiente();
  ancorador = new Ancorador(destinosAncora);
  await carregarUltimasAncoras(ancorador);
  // Alertas (opcional). Configuração inválida derruba a partida, como a da âncora.
  const configAlertas = lerConfigAlertas();
  const deps = {
    fetchImpl: fetchSomenteLeitura,
    agora: () => new Date(),
    alertas: configAlertas ? { config: configAlertas, enviadores: criarEnviadores(configAlertas, VERSAO) } : null,
  };
  log.info("coletor iniciado", {
    intervaloMs: INTERVALO_MS,
    destinosAncora: destinosAncora.map((d) => d.nome),
    // Só canal, host e severidade vão para o log (caminho, usuário e segredo ficam de fora).
    alertas: configAlertas ? descreverCanais(configAlertas) : "desligados",
  });
  // Heartbeat independente do laço: uma coleta longa não deixa o painel achar que o coletor parou.
  void heartbeatSeVencido();
  setInterval(() => void heartbeatSeVencido(), HEARTBEAT_MS / 2).unref();
  while (!encerrar) {
    await retencaoSeVencida();
    await agendamentoSeVencido();
    await ancoraSeVencida();
    await entregaSeVencida(deps.alertas);
    try {
      const coleta = await reivindicarColeta();
      if (coleta) {
        await executarColeta(coleta, deps);
        continue;
      }
    } catch (erro) {
      log.erro("falha no laço do coletor", { erro: erro instanceof Error ? erro.name : "desconhecido" });
    }
    await new Promise((r) => setTimeout(r, INTERVALO_MS));
  }
  log.info("coletor encerrado");
}

principal().catch((erro) => {
  log.erro("coletor não iniciou", { erro: erro instanceof Error ? erro.name : "desconhecido", ...(erro instanceof ErroAncora || erro instanceof ErroRoleColetor || erro instanceof ErroConfigAlertas ? { motivo: erro.message } : {}) });
  process.exit(1);
});
