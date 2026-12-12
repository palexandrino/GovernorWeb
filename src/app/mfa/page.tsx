import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import CartaoCentral from "@/components/CartaoCentral";
import Marca from "@/components/Marca";
import { opcoesAuth } from "@/lib/auth";
import { comOperador } from "@/lib/db/prisma";
import FormularioMfa from "./FormularioMfa";

export const metadata: Metadata = { title: "Verificação em duas etapas · GovernorWeb" };

export default async function Mfa() {
  await connection();
  const sessao = await getServerSession(opcoesAuth);
  const operadorId = sessao?.operador?.id;
  if (!operadorId) redirect("/login");
  if (sessao.operador.mfaVerificado) redirect("/organizacao");

  const mfa = await comOperador(operadorId, (tx) =>
    tx.operadorMfa.findUnique({ where: { operadorId }, select: { ativo: true } }),
  );
  const configurado = mfa?.ativo === true;

  return (
    <CartaoCentral>
      <Marca subtitulo="Verificação em duas etapas" />
      <h1 className="mt-6 text-lg font-semibold text-white">
        {configurado ? "Confirme sua identidade" : "Ative o segundo fator"}
      </h1>
      <p className="mt-1 text-sm text-slate-400">
        {configurado
          ? "Digite o código do aplicativo autenticador."
          : "O GovernorWeb exige um aplicativo autenticador (Microsoft Authenticator, Google Authenticator ou similar) para todos os operadores."}
      </p>
      <FormularioMfa configurado={configurado} />
    </CartaoCentral>
  );
}
