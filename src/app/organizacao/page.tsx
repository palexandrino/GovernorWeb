import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import CartaoCentral from "@/components/CartaoCentral";
import Marca from "@/components/Marca";
import { opcoesAuth } from "@/lib/auth";
import { comOperador } from "@/lib/db/prisma";
import ListaOrganizacoes from "./ListaOrganizacoes";

export const metadata: Metadata = { title: "Organização · GovernorWeb" };

export default async function Organizacao() {
  await connection();
  const sessao = await getServerSession(opcoesAuth);
  const operadorId = sessao?.operador?.id;
  if (!operadorId) redirect("/login");
  if (!sessao.operador.mfaVerificado) redirect("/mfa");

  // A RLS devolve só as associações do próprio operador.
  const membros = await comOperador(operadorId, (tx) =>
    tx.membro.findMany({
      where: { operadorId },
      select: { papel: true, organizacao: { select: { id: true, nome: true } } },
      orderBy: { organizacao: { nome: "asc" } },
    }),
  );
  const opcoes = membros.map((m) => ({ id: m.organizacao.id, nome: m.organizacao.nome, papel: m.papel }));

  return (
    <CartaoCentral>
      <Marca subtitulo="Escolha a organização" />
      <h1 className="mt-6 text-lg font-semibold text-white">Organizações</h1>
      {opcoes.length > 0 ? (
        <ListaOrganizacoes opcoes={opcoes} />
      ) : (
        <p className="mt-4 rounded-lg border border-slate-800 bg-slate-950 p-4 text-sm text-slate-400">
          Você ainda não faz parte de nenhuma organização. Peça acesso a um administrador. Na primeira instalação, use o
          script de bootstrap descrito no README.
        </p>
      )}
    </CartaoCentral>
  );
}
