/**
 * Limitador de tentativas em memória (janela fixa).
 *
 * Suficiente para uma única instância. Com várias réplicas, troque o Map por um
 * armazenamento compartilhado (ex.: tabela no PostgreSQL) mantendo a mesma interface.
 */
import "server-only";

type Registro = { contagem: number; expiraEm: number };

const registros = new Map<string, Registro>();
let ultimaLimpeza = Date.now();

function limparExpirados(agora: number) {
  if (agora - ultimaLimpeza < 60_000) return;
  ultimaLimpeza = agora;
  for (const [chave, reg] of registros) {
    if (reg.expiraEm <= agora) registros.delete(chave);
  }
}

export type ResultadoLimite = { permitido: boolean; restantes: number; tentarEmSegundos: number };

export function consumir(chave: string, limite: number, janelaMs: number): ResultadoLimite {
  const agora = Date.now();
  limparExpirados(agora);

  const atual = registros.get(chave);
  if (!atual || atual.expiraEm <= agora) {
    registros.set(chave, { contagem: 1, expiraEm: agora + janelaMs });
    return { permitido: true, restantes: limite - 1, tentarEmSegundos: 0 };
  }

  atual.contagem += 1;
  const permitido = atual.contagem <= limite;
  return {
    permitido,
    restantes: Math.max(0, limite - atual.contagem),
    tentarEmSegundos: permitido ? 0 : Math.ceil((atual.expiraEm - agora) / 1000),
  };
}

/** Consulta sem consumir: diz se ainda há tentativas na janela atual. */
export function temSaldo(chave: string, limite: number): boolean {
  const atual = registros.get(chave);
  return !atual || atual.expiraEm <= Date.now() || atual.contagem < limite;
}

export function zerar(chave: string) {
  registros.delete(chave);
}

// Limites usados pela aplicação
export const LIMITES = {
  // Janela curta contra rajada e janela diária contra tentativa lenta e persistente.
  totpPorOperador: { limite: 5, janelaMs: 15 * 60_000 },
  totpPorOperadorDiario: { limite: 15, janelaMs: 24 * 60 * 60_000 },
  configuracaoMfa: { limite: 5, janelaMs: 15 * 60_000 },
} as const;
