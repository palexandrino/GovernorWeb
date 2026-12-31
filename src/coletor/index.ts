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
import { agendarColetasVencidas, aplicarRetencaoColetas, aplicarRetencaoGeral, registrarHeartbeat, reivindicarColeta } from "@/lib/db/prisma";
import { HEARTBEAT_MS } from "@/lib/coleta/operacao";
import { executarColeta } from "@/lib/coleta/executar";
import { log } from "@/lib/log";

const INTERVALO_MS = Math.max(Number(process.env.GW_COLETOR_INTERVALO_MS ?? 15_000), 2_000);
// Retenção da timeline (LGPD) em todas as organizações, mesmo sem coleta nova.
const RETENCAO_MS = Math.max(Number(process.env.GW_RETENCAO_INTERVALO_MS ?? 3_600_000), 60_000);
// Coletas agendadas: confere a cada minuto o que venceu (o menor intervalo é 1 hora).
const AGENDAMENTO_MS = Math.max(Number(process.env.GW_AGENDAMENTO_INTERVALO_MS ?? 60_000), 10_000);
let encerrar = false;
let ultimaRetencao = 0;
let ultimoAgendamento = 0;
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

process.on("SIGTERM", () => (encerrar = true));
process.on("SIGINT", () => (encerrar = true));

async function principal() {
  log.info("coletor iniciado", { intervaloMs: INTERVALO_MS });
  // Heartbeat independente do laço: uma coleta longa não deixa o painel achar que o coletor parou.
  void heartbeatSeVencido();
  setInterval(() => void heartbeatSeVencido(), HEARTBEAT_MS / 2).unref();
  while (!encerrar) {
    await retencaoSeVencida();
    await agendamentoSeVencido();
    try {
      const coleta = await reivindicarColeta();
      if (coleta) {
        await executarColeta(coleta);
        continue;
      }
    } catch (erro) {
      log.erro("falha no laço do coletor", { erro: erro instanceof Error ? erro.name : "desconhecido" });
    }
    await new Promise((r) => setTimeout(r, INTERVALO_MS));
  }
  log.info("coletor encerrado");
}

void principal();
