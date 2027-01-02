/**
 * Monta o enviador de cada canal configurado. Cada enviador recebe um alerta e devolve ok ou o
 * motivo curto da falha; a fila, as tentativas e a ordem ficam em entregar.ts, iguais para todos.
 */
import type { Canal, ConfigAlertas } from "./config";
import { criarClienteEmail } from "./email";
import type { ResultadoEnvio } from "./http-saida";
import type { AlertaParaEnvio } from "./montar";
import { criarClienteSentinel } from "./sentinel";
import { criarClienteSyslog } from "./syslog";
import { criarClienteJira, criarClienteServiceNow } from "./tickets";
import { criarClienteWebhook } from "./webhook";

export type Enviar = (alerta: AlertaParaEnvio, agora?: Date) => Promise<ResultadoEnvio>;
export type Enviadores = ReadonlyMap<Canal, Enviar>;

export function criarEnviadores(config: ConfigAlertas, versao = ""): Enviadores {
  const mapa = new Map<Canal, Enviar>();
  for (const c of config.canais) {
    switch (c.canal) {
      case "WEBHOOK":
        mapa.set(c.canal, criarClienteWebhook(c, config.urlPublica));
        break;
      case "EMAIL":
        mapa.set(c.canal, criarClienteEmail(c, config.urlPublica));
        break;
      case "SENTINEL":
        mapa.set(c.canal, criarClienteSentinel(c, config.urlPublica));
        break;
      case "SYSLOG":
        mapa.set(c.canal, criarClienteSyslog(c, config.urlPublica, versao));
        break;
      case "JIRA":
        mapa.set(c.canal, criarClienteJira(c, config.urlPublica));
        break;
      case "SERVICENOW":
        mapa.set(c.canal, criarClienteServiceNow(c, config.urlPublica));
        break;
    }
  }
  return mapa;
}
