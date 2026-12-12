import type { Metadata } from "next";
import { connection } from "next/server";
import CartaoCentral from "@/components/CartaoCentral";
import Marca from "@/components/Marca";
import { configEntra, configGoogle } from "@/lib/env";
import BotoesLogin from "./BotoesLogin";

export const metadata: Metadata = { title: "Entrar · GovernorWeb" };

// Mensagens genéricas: não revelam se a conta existe nem o motivo exato da recusa.
const ERRO_PADRAO = "Não foi possível entrar. Tente novamente.";
const ERROS = new Map<string, string>([["AccessDenied", "Acesso negado. Use uma conta do tenant ou domínio autorizado."]]);

export default async function Login({ searchParams }: PageProps<"/login">) {
  await connection();
  const { error } = await searchParams;
  const codigo = typeof error === "string" ? error : undefined;
  const mensagem = codigo ? (ERROS.get(codigo) ?? ERRO_PADRAO) : null;

  return (
    <CartaoCentral>
      <Marca subtitulo="Governança de identidade e nuvem" />
      <h1 className="mt-6 text-lg font-semibold text-white">Acessar a plataforma</h1>
      <p className="mt-1 text-sm text-slate-400">Entre com a conta corporativa. O segundo fator é pedido em seguida.</p>
      {mensagem ? (
        <p role="alert" className="mt-4 rounded-lg border border-red-800/60 bg-red-950/40 p-3 text-sm text-red-200">
          {mensagem}
        </p>
      ) : null}
      <div className="mt-6">
        <BotoesLogin entra={Boolean(configEntra())} google={Boolean(configGoogle())} />
      </div>
      <p className="mt-6 text-xs text-slate-500">Somente leitura: o GovernorWeb nunca altera os ambientes monitorados.</p>
    </CartaoCentral>
  );
}
