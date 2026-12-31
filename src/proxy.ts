/**
 * Proxy do Next 16 (substitui o antigo middleware.ts).
 *
 * Primeira barreira de acesso e Content-Security-Policy com nonce por requisição.
 * A barreira definitiva continua em `src/lib/sessao.ts`, que relê a sessão no servidor.
 */
import { NextResponse, type NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";

// /api/v1: API de métricas para o GRCWeb, autenticada por token de API na própria rota (sem sessão).
const PUBLICAS = [/^\/login\/?$/, /^\/api\/auth\//, /^\/api\/v1\//];
// Etapas intermediárias do login: exigem sessão, mas não MFA nem organização.
const ETAPA_MFA = [/^\/mfa\/?$/, /^\/api\/mfa\//];
const ETAPA_ORGANIZACAO = [/^\/organizacao\/?$/];

function politicaCsp(nonce: string): string {
  const dev = process.env.NODE_ENV !== "production";
  const https = (process.env.NEXTAUTH_URL ?? "").startsWith("https://");
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Tailwind e o Next injetam estilos inline; scripts continuam restritos ao nonce.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${dev ? " ws:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://login.microsoftonline.com https://accounts.google.com",
    "frame-ancestors 'none'",
    ...(https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

const casa = (padroes: RegExp[], caminho: string) => padroes.some((p) => p.test(caminho));

function negar(req: NextRequest, ehApi: boolean, destino: string, status = 401) {
  if (ehApi) return NextResponse.json({ erro: "Acesso negado." }, { status });
  const url = new URL(destino, req.url);
  if (destino === "/login") url.searchParams.set("callbackUrl", req.nextUrl.pathname);
  return NextResponse.redirect(url);
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const ehApi = pathname.startsWith("/api/");

  if (!casa(PUBLICAS, pathname)) {
    const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
    if (!token?.operadorId) return negar(req, ehApi, "/login");

    const naEtapaMfa = casa(ETAPA_MFA, pathname);
    if (!token.mfaVerificado && !naEtapaMfa) return negar(req, ehApi, "/mfa", 403);

    const naEtapaOrg = casa(ETAPA_ORGANIZACAO, pathname);
    if (token.mfaVerificado && !token.organizacaoId && !naEtapaOrg && !naEtapaMfa) {
      return negar(req, ehApi, "/organizacao", 403);
    }
  }

  if (ehApi) return NextResponse.next();

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = politicaCsp(nonce);
  const cabecalhos = new Headers(req.headers);
  cabecalhos.set("x-nonce", nonce);
  cabecalhos.set("Content-Security-Policy", csp);

  const resposta = NextResponse.next({ request: { headers: cabecalhos } });
  resposta.headers.set("Content-Security-Policy", csp);
  return resposta;
}

// Só ficam de fora os arquivos do próprio Next e os arquivos públicos conhecidos.
// Rotas dinâmicas terminadas em ".png" ou similares continuam passando pelo proxy.
export const config = {
  matcher: ["/((?!_next/static/|_next/image|favicon\\.ico$|robots\\.txt$).*)"],
};
