import { connection } from "next/server";
import Marca from "@/components/Marca";
import MenuOperador from "@/components/MenuOperador";
import NavPainel from "@/components/NavPainel";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";

export default async function PainelLayout({ children }: LayoutProps<"/">) {
  await connection();
  const sessao = await exigirSessao();
  const organizacao = await comOrganizacao(sessao, (tx) =>
    tx.organizacao.findUnique({ where: { id: sessao.organizacaoId }, select: { nome: true } }),
  );

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-50 w-full border-b border-slate-800 bg-slate-900/60 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-4">
          <Marca subtitulo={organizacao?.nome ?? "Organização"} />
          <MenuOperador nome={sessao.nome} papel={sessao.papel} />
        </div>
        <NavPainel admin={sessao.papel === "ADMIN"} />
      </header>
      <div className="w-full flex-1">{children}</div>
    </div>
  );
}
