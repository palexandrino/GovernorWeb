/**
 * Camada de acesso à sessão (Data Access Layer).
 *
 * O proxy bloqueia cedo, mas a barreira definitiva é aqui: toda página e rota
 * que lê dados chama `exigirSessao`, que confere MFA, organização e papel.
 */
import "server-only";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { opcoesAuth, type Papel } from "@/lib/auth";

export interface SessaoValida {
  operadorId: string;
  organizacaoId: string;
  papel: Papel;
  nome: string;
  email: string;
}

/** Para páginas: redireciona quando falta login, MFA ou organização. */
export async function exigirSessao(papelMinimo: Papel = "LEITOR"): Promise<SessaoValida> {
  const sessao = await getServerSession(opcoesAuth);
  const op = sessao?.operador;
  if (!op?.id) redirect("/login");
  if (!op.mfaVerificado) redirect("/mfa");
  if (!op.organizacaoId || !op.papel) redirect("/organizacao");
  if (papelMinimo === "ADMIN" && op.papel !== "ADMIN") redirect("/");
  return { operadorId: op.id, organizacaoId: op.organizacaoId, papel: op.papel, nome: op.nome, email: op.email };
}

/** Para rotas de API: devolve null em vez de redirecionar. */
export async function sessaoParaApi(papelMinimo: Papel = "LEITOR"): Promise<SessaoValida | null> {
  const sessao = await getServerSession(opcoesAuth);
  const op = sessao?.operador;
  if (!op?.id || !op.mfaVerificado || !op.organizacaoId || !op.papel) return null;
  if (papelMinimo === "ADMIN" && op.papel !== "ADMIN") return null;
  return { operadorId: op.id, organizacaoId: op.organizacaoId, papel: op.papel, nome: op.nome, email: op.email };
}

/** Rotas de API próprias conferem a origem do pedido (proteção contra CSRF). */
export function origemConfiavel(req: Request): boolean {
  const esperada = process.env.NEXTAUTH_URL;
  const origem = req.headers.get("origin");
  if (!esperada || !origem) return false;
  try {
    return new URL(origem).origin === new URL(esperada).origin;
  } catch {
    return false;
  }
}
