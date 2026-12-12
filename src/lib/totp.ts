/**
 * TOTP (RFC 6238) com otplib: tolerância de um passo (±30 s) e bloqueio de reuso do mesmo código.
 */
import "server-only";
import { generateSecret, generateURI, verify } from "otplib";

const TOLERANCIA_SEGUNDOS = 30;
const EMISSOR = "GovernorWeb";

export function novoSegredoTotp(): string {
  return generateSecret();
}

export function uriTotp(email: string, segredo: string): string {
  return generateURI({ issuer: EMISSOR, label: email, secret: segredo });
}

/**
 * Devolve o passo de tempo aceito (para gravar e impedir replay) ou null se o código for inválido.
 * Um código de passo igual ou anterior ao último aceito é recusado.
 */
export async function verificarTotp(
  segredo: string,
  codigo: string,
  ultimoPassoUsado: number | null,
): Promise<number | null> {
  if (!/^\d{6}$/.test(codigo)) return null;
  try {
    const resultado = await verify({
      secret: segredo,
      token: codigo,
      epochTolerance: TOLERANCIA_SEGUNDOS,
      ...(ultimoPassoUsado !== null ? { afterTimeStep: ultimoPassoUsado } : {}),
    });
    if (!resultado.valid) return null;
    const passo = (resultado as { timeStep?: number }).timeStep;
    return typeof passo === "number" ? passo : null;
  } catch {
    return null;
  }
}
