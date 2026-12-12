/**
 * Autenticação dos operadores do painel (NextAuth v4, sessão em JWT cifrado).
 *
 * Fluxo:
 *  1. Login OIDC com Microsoft Entra ID (tenant fixo, sem convidados) ou Google (domínio fixo).
 *  2. TOTP próprio do GovernorWeb, obrigatório para todos os operadores.
 *  3. Escolha da organização ativa, conferida contra a tabela `membro`.
 *
 * As etapas 2 e 3 chegam pelo `update()` da sessão e são validadas AQUI, no servidor.
 * Nada que o navegador manda é aceito sem conferência no banco.
 *
 * Sessão:
 *  - tempo absoluto de 12 h desde o login (não renova com uso);
 *  - inatividade de 2 h (maxAge do JWT);
 *  - revogação: `sessao_versao` do operador, conferida a cada minuto; o logout a incrementa.
 */
import "server-only";
import type { NextAuthOptions } from "next-auth";
import type { JWT } from "next-auth/jwt";
import AzureADProvider from "next-auth/providers/azure-ad";
import GoogleProvider from "next-auth/providers/google";
import { z } from "zod";
import { chaveTotp, configEntra, configGoogle, segredoNextAuth } from "@/lib/env";
import {
  comOperador,
  comOrganizacao,
  registrarEventoSeguranca,
  registrarLoginOperador,
  revogarSessoes,
} from "@/lib/db/prisma";
import { decifrar } from "@/lib/cripto";
import { verificarTotp } from "@/lib/totp";
import { consumir, LIMITES, temSaldo, zerar } from "@/lib/rate-limit";
import { registrarAuditoria } from "@/lib/auditoria";

export type Papel = "ADMIN" | "LEITOR";

const DURACAO_ABSOLUTA_MS = 12 * 60 * 60_000;
const INATIVIDADE_S = 2 * 60 * 60;
const REVALIDAR_MS = 60_000;

declare module "next-auth/jwt" {
  interface JWT {
    operadorId?: string;
    provedor?: "ENTRA" | "GOOGLE";
    autenticadoEm?: number;
    sessaoVersao?: number;
    mfaVerificado?: boolean;
    organizacaoId?: string | null;
    papel?: Papel | null;
    revalidadoEm?: number;
  }
}

declare module "next-auth" {
  interface Session {
    operador: {
      id: string;
      nome: string;
      email: string;
      mfaVerificado: boolean;
      organizacaoId: string | null;
      papel: Papel | null;
    };
  }
}

const esquemaAtualizacao = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("verificarTotp"), codigo: z.string().regex(/^\d{6}$/) }),
  z.object({ acao: z.literal("selecionarOrganizacao"), organizacaoId: z.uuid() }),
]);

function montarProvedores(): NextAuthOptions["providers"] {
  const provedores: NextAuthOptions["providers"] = [];
  const entra = configEntra();
  if (entra) {
    provedores.push(
      AzureADProvider({
        clientId: entra.clientId,
        clientSecret: entra.clientSecret,
        tenantId: entra.tenantId,
        authorization: { params: { scope: "openid profile email" } },
        checks: ["pkce", "state", "nonce"],
        // Sobrescreve o padrão, que busca a foto no Graph e a coloca inteira no cookie de sessão.
        profile(perfil) {
          const p = perfil as { sub: string; name?: string; email?: string; preferred_username?: string };
          return { id: p.sub, name: p.name ?? "", email: p.email ?? p.preferred_username ?? "", image: null };
        },
      }),
    );
  }
  const google = configGoogle();
  if (google) {
    provedores.push(
      GoogleProvider({
        clientId: google.clientId,
        clientSecret: google.clientSecret,
        authorization: { params: { hd: google.dominioPermitido, prompt: "select_account" } },
        checks: ["pkce", "state", "nonce"],
      }),
    );
  }
  return provedores;
}

/**
 * Fim de sessão: o cookie só é regravado na próxima resposta, então várias requisições
 * podem chegar com o token antigo. O evento é gravado uma vez a cada 10 min por operador.
 */
async function registrarFimDeSessao(tipo: "SESSAO_EXPIRADA" | "SESSAO_REVOGADA", operadorId: string) {
  if (consumir(`evt:${tipo}:${operadorId}`, 1, 10 * 60_000).permitido) {
    await registrarEventoSeguranca({ tipo, operadorId });
  }
}

/** Token sem identidade: o proxy e a DAL tratam como não autenticado. */
function tokenEncerrado(token: JWT): JWT {
  return { name: token.name, email: token.email };
}

/** Papel do operador numa organização. Null se ele não for membro. */
async function papelNaOrganizacao(operadorId: string, organizacaoId: string): Promise<Papel | null> {
  const membro = await comOperador(operadorId, (tx) =>
    tx.membro.findUnique({
      where: { organizacaoId_operadorId: { organizacaoId, operadorId } },
      select: { papel: true },
    }),
  );
  return membro?.papel === "ADMIN" || membro?.papel === "LEITOR" ? membro.papel : null;
}

async function versaoDaSessao(operadorId: string): Promise<number | null> {
  const operador = await comOperador(operadorId, (tx) =>
    tx.operador.findUnique({ where: { id: operadorId }, select: { sessaoVersao: true } }),
  );
  return operador?.sessaoVersao ?? null;
}

async function validarTotp(operadorId: string, codigo: string): Promise<boolean> {
  // Janela curta conta toda tentativa; a diária conta só FALHAS (acertos não travam o operador).
  const chaveDiaria = `totp-falhas-dia:${operadorId}`;
  const curto = consumir(`totp:${operadorId}`, LIMITES.totpPorOperador.limite, LIMITES.totpPorOperador.janelaMs);
  const diarioOk = temSaldo(chaveDiaria, LIMITES.totpPorOperadorDiario.limite);
  if (!curto.permitido || !diarioOk) {
    await registrarEventoSeguranca({ tipo: "TOTP_BLOQUEADO", operadorId, detalhes: { diario: !diarioOk } });
    return false;
  }
  const registrarFalha = () =>
    consumir(chaveDiaria, LIMITES.totpPorOperadorDiario.limite, LIMITES.totpPorOperadorDiario.janelaMs);

  const mfa = await comOperador(operadorId, (tx) =>
    tx.operadorMfa.findUnique({ where: { operadorId }, select: { segredoCifrado: true, ultimoPasso: true, ativo: true } }),
  );
  if (!mfa) return false;

  const segredo = decifrar(mfa.segredoCifrado, chaveTotp(), `totp:${operadorId}`);
  const ultimo = mfa.ultimoPasso === null ? null : Number(mfa.ultimoPasso);
  const passo = await verificarTotp(segredo, codigo, ultimo);
  if (passo === null) {
    registrarFalha();
    await registrarEventoSeguranca({ tipo: "TOTP_FALHOU", operadorId });
    return false;
  }

  // Gravação condicional e atômica do passo: duas requisições simultâneas com o
  // mesmo código não passam as duas (anti-replay sem corrida).
  const gravados = await comOperador(operadorId, (tx) =>
    tx.operadorMfa.updateMany({
      where: { operadorId, OR: [{ ultimoPasso: null }, { ultimoPasso: { lt: BigInt(passo) } }] },
      data: { ultimoPasso: BigInt(passo), ativo: true, atualizadoEm: new Date() },
    }),
  );
  if (gravados.count !== 1) {
    registrarFalha();
    await registrarEventoSeguranca({ tipo: "TOTP_FALHOU", operadorId, detalhes: { replay: true } });
    return false;
  }

  zerar(`totp:${operadorId}`);
  await registrarEventoSeguranca({ tipo: mfa.ativo ? "TOTP_VALIDADO" : "TOTP_ATIVADO", operadorId });
  return true;
}

export const opcoesAuth: NextAuthOptions = {
  secret: segredoNextAuth(),
  providers: montarProvedores(),
  session: { strategy: "jwt", maxAge: INATIVIDADE_S, updateAge: 5 * 60 },
  pages: { signIn: "/login", error: "/login" },
  callbacks: {
    async signIn({ account, profile }) {
      if (!account || !profile) return false;

      if (account.provider === "azure-ad") {
        const entra = configEntra();
        const p = profile as { tid?: string; idp?: string };
        const tenantCerto = Boolean(entra && p.tid && p.tid.toLowerCase() === entra.tenantId.toLowerCase());
        // A claim `idp` aparece para contas autenticadas por outro provedor (convidados B2B, MSA).
        const convidado = typeof p.idp === "string" && p.idp.length > 0;
        if (tenantCerto && !convidado) return true;
        await registrarEventoSeguranca({
          tipo: "LOGIN_NEGADO",
          operadorId: null,
          provedor: "ENTRA",
          detalhes: { motivo: convidado ? "convidado" : "tenant" },
        });
        return false;
      }

      if (account.provider === "google") {
        const google = configGoogle();
        const p = profile as { email?: string; email_verified?: boolean; hd?: string };
        const aceito = Boolean(
          google &&
            p.email_verified === true &&
            p.hd?.toLowerCase() === google.dominioPermitido &&
            p.email?.toLowerCase().endsWith(`@${google.dominioPermitido}`),
        );
        if (aceito) return true;
        await registrarEventoSeguranca({ tipo: "LOGIN_NEGADO", operadorId: null, provedor: "GOOGLE", detalhes: { motivo: "dominio" } });
        return false;
      }
      return false;
    },

    async jwt({ token, account, profile, trigger, session }) {
      // Primeiro login: registra o operador e começa sem MFA nem organização.
      if (account && profile) {
        const provedor = account.provider === "azure-ad" ? "ENTRA" : "GOOGLE";
        const p = profile as { oid?: string; preferred_username?: string; email?: string };
        const sujeito = provedor === "ENTRA" ? (p.oid ?? account.providerAccountId) : account.providerAccountId;
        const email = (token.email ?? p.email ?? p.preferred_username ?? "").toLowerCase();
        const operadorId = await registrarLoginOperador({ provedor, sujeito, email, nome: token.name ?? "" });
        await registrarEventoSeguranca({ tipo: "LOGIN", operadorId, provedor });

        return {
          name: token.name,
          email,
          operadorId,
          provedor,
          autenticadoEm: Date.now(),
          sessaoVersao: (await versaoDaSessao(operadorId)) ?? 0,
          mfaVerificado: false,
          organizacaoId: null,
          papel: null,
          revalidadoEm: Date.now(),
        };
      }

      if (!token.operadorId) return token;

      // Tempo absoluto: a sessão acaba 12 h após o login, mesmo com uso contínuo.
      if (!token.autenticadoEm || Date.now() - token.autenticadoEm > DURACAO_ABSOLUTA_MS) {
        await registrarFimDeSessao("SESSAO_EXPIRADA", token.operadorId);
        return tokenEncerrado(token);
      }

      // Revalidação periódica: sessão revogada ou vínculo removido perdem o acesso.
      if (Date.now() - (token.revalidadoEm ?? 0) > REVALIDAR_MS) {
        const versao = await versaoDaSessao(token.operadorId);
        if (versao === null || versao !== token.sessaoVersao) {
          await registrarFimDeSessao("SESSAO_REVOGADA", token.operadorId);
          return tokenEncerrado(token);
        }
        if (token.organizacaoId) {
          const papel = await papelNaOrganizacao(token.operadorId, token.organizacaoId);
          token.papel = papel;
          if (!papel) token.organizacaoId = null;
        }
        token.revalidadoEm = Date.now();
      }

      if (trigger === "update") {
        const pedido = esquemaAtualizacao.safeParse(session);
        if (!pedido.success) return token;

        if (pedido.data.acao === "verificarTotp") {
          token.mfaVerificado = await validarTotp(token.operadorId, pedido.data.codigo);
          return token;
        }

        // Selecionar organização exige MFA concluído e vínculo real no banco.
        if (pedido.data.acao === "selecionarOrganizacao" && token.mfaVerificado) {
          const operadorId = token.operadorId;
          const organizacaoId = pedido.data.organizacaoId;
          const papel = await papelNaOrganizacao(operadorId, organizacaoId);
          if (papel) {
            token.organizacaoId = organizacaoId;
            token.papel = papel;
            await comOrganizacao({ organizacaoId, operadorId }, (tx) =>
              registrarAuditoria(tx, { organizacaoId, operadorId, acao: "ORGANIZACAO_SELECIONADA" }),
            );
          }
        }
      }
      return token;
    },

    async session({ session, token }) {
      session.operador = {
        id: token.operadorId ?? "",
        nome: token.name ?? "",
        email: token.email ?? "",
        mfaVerificado: token.mfaVerificado === true,
        organizacaoId: token.organizacaoId ?? null,
        papel: token.papel ?? null,
      };
      return session;
    },
  },
  events: {
    // Logout invalida TODOS os JWTs do operador, não só o cookie deste navegador.
    async signOut({ token }) {
      if (token?.operadorId) {
        await revogarSessoes(token.operadorId);
        await registrarEventoSeguranca({ tipo: "LOGOUT", operadorId: token.operadorId });
      }
    },
  },
};
