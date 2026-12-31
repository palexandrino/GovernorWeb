/**
 * Formato dos identificadores externos, igual para a API de cadastro e para `npm run autorizar`
 * (T38, #42): o que o operador autoriza precisa casar exatamente com o que a API grava.
 * Sem dependências: o script do operador importa este módulo fora do Next.
 */

/** Nome de organização do DevOps: letras, números e hífen (1 a 50), sem hífen nas pontas. */
export function organizacaoDevOpsValida(nome: string): boolean {
  // Sem quantificador aninhado (ReDoS): tamanho, alfabeto e pontas conferidos separadamente.
  return nome.length >= 1 && nome.length <= 50 && /^[a-z0-9-]+$/i.test(nome) && !nome.startsWith("-") && !nome.endsWith("-");
}

export const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Domínio DNS: dois ou mais rótulos de letras, números e hífen; o último só letras. */
export function dominioValido(d: string): boolean {
  const rotulos = d.split(".");
  return (
    d.length <= 253 &&
    rotulos.length >= 2 &&
    rotulos.every((r) => r.length >= 1 && r.length <= 63 && /^[a-z0-9-]+$/.test(r) && !r.startsWith("-") && !r.endsWith("-")) &&
    /^[a-z]{2,}$/.test(rotulos.at(-1) ?? "")
  );
}

export const TIPOS_IDENTIFICADOR = ["MICROSOFT", "GOOGLE", "AZURE_DEVOPS"] as const;
export type TipoIdentificador = (typeof TIPOS_IDENTIFICADOR)[number];

/** Normaliza (minúsculas, sem espaços) e valida pelo tipo. Devolve a forma gravada ou uma mensagem de erro. */
export function normalizarIdentificador(tipo: TipoIdentificador, bruto: string): { ok: true; valor: string } | { ok: false; erro: string } {
  const valor = bruto.trim().toLowerCase();
  switch (tipo) {
    case "MICROSOFT":
      return GUID.test(valor) ? { ok: true, valor } : { ok: false, erro: "MICROSOFT espera o ID do tenant (GUID, sem chaves), não o domínio .onmicrosoft.com." };
    case "GOOGLE":
      return dominioValido(valor) ? { ok: true, valor } : { ok: false, erro: "GOOGLE espera o domínio primário do Workspace (ex.: empresa.com.br, sem ponto final)." };
    case "AZURE_DEVOPS":
      return organizacaoDevOpsValida(valor) ? { ok: true, valor } : { ok: false, erro: "AZURE_DEVOPS espera só o nome da organização (o que vem depois de dev.azure.com/)." };
  }
}
