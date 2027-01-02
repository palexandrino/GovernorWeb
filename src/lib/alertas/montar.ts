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

/** Partes comuns a todos os canais: título, rótulos, link e a frase curta. Nada de dado pessoal. */
export function resumoDoAlerta(a: AlertaParaEnvio, urlPublica: string | null) {
  const titulo = tituloDaCategoria(a.origem, a.categoria);
  const caminho = a.origem === "DETECCAO" ? `/deteccoes?regra=${encodeURIComponent(a.categoria)}` : `/mudancas?tipo=${encodeURIComponent(a.categoria)}`;
  const link = urlPublica ? `${urlPublica}${caminho}` : null;
  const tipo = a.origem === "DETECCAO" ? "Detecção" : "Mudança";
  const rotuloSeveridade = ROTULO_SEVERIDADE.get(a.severidade) ?? a.severidade;
  const assunto = `[GovernorWeb] ${tipo} ${rotuloSeveridade}: ${titulo}`;
  const frase = `${assunto}.${link ? ` Detalhes: ${link}` : " Detalhes no painel do GovernorWeb."}`;
  return { titulo, link, tipo, rotuloSeveridade, assunto, frase };
}

export function montarCorpo(a: AlertaParaEnvio, urlPublica: string | null): string {
  const { titulo, link, frase } = resumoDoAlerta(a, urlPublica);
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
    text: frase,
  });
}

/** Texto do e-mail e da descrição dos chamados: o que aconteceu, onde ver e o id para deduplicar. */
export function textoDoAlerta(a: AlertaParaEnvio, urlPublica: string | null): string {
  const r = resumoDoAlerta(a, urlPublica);
  return [
    `${r.tipo} de severidade ${r.rotuloSeveridade}: ${r.titulo}.`,
    "",
    `Quando: ${a.criadoEm.toISOString()}`,
    `Categoria: ${a.categoria}`,
    `Organização no GovernorWeb: ${a.organizacaoId}`,
    `Id do alerta: ${a.id}`,
    "",
    r.link ? `Detalhes (com login e MFA): ${r.link}` : "Detalhes no painel do GovernorWeb (com login e MFA).",
    "",
    "Este aviso não traz dados de pessoas: quem, de onde e o quê ficam na tela, onde vale a permissão de cada um.",
  ].join("\n");
}

/**
 * Assinatura HMAC-SHA256 de `${timestamp}.${corpo}`, em hexadecimal. O receptor recalcula com a
 * mesma chave e recusa timestamp antigo (proteção contra repetição).
 */
export function assinar(corpo: string, segredo: string, timestamp: number): string {
  return createHmac("sha256", segredo).update(`${timestamp}.${corpo}`).digest("hex");
}
