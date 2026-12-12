/**
 * Logger estruturado (JSON em uma linha), pronto para Log Analytics.
 *
 * Campos com nome sensível são substituídos por "[REDIGIDO]" antes de sair,
 * em qualquer nível de aninhamento. Nunca registre o corpo de eventos coletados.
 */

const CHAVES_SENSIVEIS = /(senha|password|secret|segredo|token|authorization|cookie|codigo|code|chave|key|assertion)/i;

type Nivel = "info" | "aviso" | "erro";

function redigir(valor: unknown, profundidade = 0): unknown {
  if (profundidade > 5) return "[PROFUNDO]";
  if (Array.isArray(valor)) return valor.map((v) => redigir(v, profundidade + 1));
  if (valor && typeof valor === "object") {
    return Object.fromEntries(
      Object.entries(valor as Record<string, unknown>).map(([k, v]) => [
        k,
        CHAVES_SENSIVEIS.test(k) ? "[REDIGIDO]" : redigir(v, profundidade + 1),
      ]),
    );
  }
  if (typeof valor === "string" && valor.length > 500) return `${valor.slice(0, 500)}…`;
  return valor;
}

function escrever(nivel: Nivel, mensagem: string, contexto?: Record<string, unknown>) {
  const linha = JSON.stringify({
    momento: new Date().toISOString(),
    nivel,
    mensagem,
    ...(contexto ? { contexto: redigir(contexto) } : {}),
  });
  if (nivel === "erro") console.error(linha);
  else if (nivel === "aviso") console.warn(linha);
  else console.info(linha);
}

export const log = {
  info: (mensagem: string, contexto?: Record<string, unknown>) => escrever("info", mensagem, contexto),
  aviso: (mensagem: string, contexto?: Record<string, unknown>) => escrever("aviso", mensagem, contexto),
  erro: (mensagem: string, contexto?: Record<string, unknown>) => escrever("erro", mensagem, contexto),
};

export const _paraTeste = { redigir };
