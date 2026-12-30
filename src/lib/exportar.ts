/**
 * Exportação de eventos da timeline. Protege contra injeção de fórmula em planilhas
 * (célula começando com =, +, -, @, tab ou CR, inclusive depois de espaços e nas formas
 * de largura cheia ＝ ＋ － ＠, vira texto) e escapa aspas.
 */
const PERIGOSO = /^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/;

export function celulaCsv(valor: unknown): string {
  if (valor === null || valor === undefined) return "";
  let t = valor instanceof Date ? valor.toISOString() : String(valor);
  if (PERIGOSO.test(t) || PERIGOSO.test(t.trimStart())) t = `'${t}`;
  return /[",\n\r;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

export function paraCsv(cabecalho: string[], linhas: unknown[][]): string {
  // BOM para o Excel reconhecer UTF-8 (acentos).
  return "\uFEFF" + [cabecalho, ...linhas].map((l) => l.map(celulaCsv).join(",")).join("\r\n") + "\r\n";
}
