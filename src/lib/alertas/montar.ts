/**
 * Corpo e assinatura do alerta. Sem dado pessoal: nada de login, nome, IP ou país. O alerta diz o
 * que aconteceu (categoria e severidade) e aponta para a tela, onde vale o controle de acesso.
 */
import { createHmac } from "node:crypto";
import { MAPA_REGRAS_DETECCAO } from "@/lib/deteccao/regras";
import { ROTULO_MUDANCA, type TipoMudanca } from "@/lib/drift/calcular";

export interface AlertaParaEnvio {
  id: string;
  organizacaoId: string;
  origem: "DETECCAO" | "MUDANCA";
  categoria: string;
  severidade: string;
  criadoEm: Date;
}

const ROTULO_SEVERIDADE = new Map([
  ["CRITICA", "CRÍTICA"],
  ["ALTA", "ALTA"],
  ["MEDIA", "MÉDIA"],
  ["BAIXA", "BAIXA"],
]);
const MAPA_MUDANCA = new Map(Object.entries(ROTULO_MUDANCA) as [TipoMudanca, string][]);

export function tituloDaCategoria(origem: AlertaParaEnvio["origem"], categoria: string): string {
  if (origem === "DETECCAO") return MAPA_REGRAS_DETECCAO.get(categoria)?.titulo ?? "Detecção";
  return MAPA_MUDANCA.get(categoria as TipoMudanca) ?? "Mudança de identidade";
}

export function montarCorpo(a: AlertaParaEnvio, urlPublica: string | null): string {
  const titulo = tituloDaCategoria(a.origem, a.categoria);
  const caminho = a.origem === "DETECCAO" ? `/deteccoes?regra=${encodeURIComponent(a.categoria)}` : `/mudancas?tipo=${encodeURIComponent(a.categoria)}`;
  const link = urlPublica ? `${urlPublica}${caminho}` : null;
  const tipo = a.origem === "DETECCAO" ? "Detecção" : "Mudança";
  const sev = ROTULO_SEVERIDADE.get(a.severidade) ?? a.severidade;
  return JSON.stringify({
    tipo: "governorweb.alerta",
    versao: 1,
    id: a.id,
    organizacao: a.organizacaoId,
    origem: a.origem,
    categoria: a.categoria,
    titulo,
    severidade: a.severidade,
    criadoEm: a.criadoEm.toISOString(),
    link,
    // Campo que o Teams (fluxo de webhook) e o Slack mostram direto.
    text: `[GovernorWeb] ${tipo} ${sev}: ${titulo}.${link ? ` Detalhes: ${link}` : " Detalhes no painel do GovernorWeb."}`,
  });
}

/**
 * Assinatura HMAC-SHA256 de `${timestamp}.${corpo}`, em hexadecimal. O receptor recalcula com a
 * mesma chave e recusa timestamp antigo (proteção contra repetição).
 */
export function assinar(corpo: string, segredo: string, timestamp: number): string {
  return createHmac("sha256", segredo).update(`${timestamp}.${corpo}`).digest("hex");
}
