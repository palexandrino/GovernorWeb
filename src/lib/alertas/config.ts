/**
 * Configuração dos alertas, lida do ambiente do coletor. A URL e a chave do webhook vêm do Key Vault
 * (segredos `gw-alerta-webhook-url` e `gw-alerta-webhook-segredo`), nunca do banco.
 */
import type { Severidade } from "@/lib/postura/regras";

export interface ConfigAlertas {
  url: URL;
  /** Chave da assinatura HMAC-SHA256 (opcional, mas recomendada). */
  segredo: string | null;
  severidadeMinima: Severidade;
  /** Endereço público da web, para o link do alerta (opcional). */
  urlPublica: string | null;
}

export class ErroConfigAlertas extends Error {}

const SEVERIDADES: readonly Severidade[] = ["BAIXA", "MEDIA", "ALTA", "CRITICA"];
const LOCAIS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Lê e valida a configuração. Sem URL, os alertas ficam desligados (devolve null). */
export function lerConfigAlertas(env: Readonly<Record<string, string | undefined>> = process.env): ConfigAlertas | null {
  const bruta = env.GW_ALERTA_WEBHOOK_URL?.trim();
  if (!bruta) return null;
  let url: URL;
  try {
    url = new URL(bruta);
  } catch {
    throw new ErroConfigAlertas("GW_ALERTA_WEBHOOK_URL não é uma URL válida");
  }
  const local = LOCAIS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local && env.NODE_ENV !== "production")) {
    throw new ErroConfigAlertas("GW_ALERTA_WEBHOOK_URL precisa ser https (http só para localhost fora de produção)");
  }
  if (url.username || url.password) throw new ErroConfigAlertas("GW_ALERTA_WEBHOOK_URL não pode ter usuário e senha na URL");
  if (url.hash) throw new ErroConfigAlertas("GW_ALERTA_WEBHOOK_URL não pode ter fragmento (#)");

  const segredo = env.GW_ALERTA_WEBHOOK_SEGREDO?.trim() || null;
  if (segredo && segredo.length < 32) throw new ErroConfigAlertas("GW_ALERTA_WEBHOOK_SEGREDO precisa ter pelo menos 32 caracteres");

  const minima = (env.GW_ALERTA_SEVERIDADE_MINIMA?.trim().toUpperCase() || "ALTA") as Severidade;
  if (!SEVERIDADES.includes(minima)) throw new ErroConfigAlertas("GW_ALERTA_SEVERIDADE_MINIMA deve ser BAIXA, MEDIA, ALTA ou CRITICA");

  let urlPublica: string | null = null;
  const publica = env.GW_URL_PUBLICA?.trim();
  if (publica) {
    try {
      const u = new URL(publica);
      if (u.protocol === "https:" || (u.protocol === "http:" && LOCAIS.has(u.hostname))) urlPublica = u.origin;
    } catch {
      // link é opcional: sem URL válida, o alerta vai sem link
    }
  }
  return { url, segredo, severidadeMinima: minima, urlPublica };
}

export function atingeSeveridade(s: Severidade, minima: Severidade): boolean {
  return SEVERIDADES.indexOf(s) >= SEVERIDADES.indexOf(minima);
}
