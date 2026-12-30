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
import { aplicarRetencaoGeral, reivindicarColeta } from "@/lib/db/prisma";
import { executarColeta } from "@/lib/coleta/executar";
import { log } from "@/lib/log";

const INTERVALO_MS = Math.max(Number(process.env.GW_COLETOR_INTERVALO_MS ?? 15_000), 2_000);
// Retenção da timeline (LGPD) em todas as organizações, mesmo sem coleta nova.
const RETENCAO_MS = Math.max(Number(process.env.GW_RETENCAO_INTERVALO_MS ?? 3_600_000), 60_000);
let encerrar = false;
let ultimaRetencao = 0;

async function retencaoSeVencida() {
  if (Date.now() - ultimaRetencao < RETENCAO_MS) return;
  ultimaRetencao = Date.now();
  try {
    const apagados = await aplicarRetencaoGeral();
    log.info("retenção aplicada", { eventosApagados: apagados });
  } catch (erro) {
    log.erro("falha na retenção", { erro: erro instanceof Error ? erro.name : "desconhecido" });
  }
}

process.on("SIGTERM", () => (encerrar = true));
process.on("SIGINT", () => (encerrar = true));

async function principal() {
  log.info("coletor iniciado", { intervaloMs: INTERVALO_MS });
  while (!encerrar) {
    await retencaoSeVencida();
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
