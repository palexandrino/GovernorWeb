import type { Metadata } from "next";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { Cabecalho, Cartao, Selo } from "@/components/ui";
import Retencao from "./Retencao";
import AcessoTimeline from "./AcessoTimeline";

export const metadata: Metadata = { title: "Configurações · GovernorWeb" };

export default async function Configuracoes() {
  const sessao = await exigirSessao("ADMIN");
  const { org, membros } = await comOrganizacao(sessao, async (tx) => ({
    org: await tx.organizacao.findUniqueOrThrow({ where: { id: sessao.organizacaoId }, select: { retencaoEventosDias: true } }),
    membros: await tx.membro.findMany({ include: { operador: { select: { nome: true, email: true } } }, orderBy: { criadoEm: "asc" } }),
  }));

  return (
    <main className="mx-auto max-w-4xl space-y-6 px-6 py-10">
      <Cabecalho titulo="Configurações" descricao="Privacidade da timeline (LGPD): por quanto tempo os eventos ficam guardados e quem pode consultá-los." />

      <Cartao titulo="Retenção da timeline">
        <Retencao dias={org.retencaoEventosDias} />
      </Cartao>

      <Cartao titulo="Quem pode ver a timeline">
        <p className="mb-3 text-xs text-slate-400">Administradores sempre podem. Para leitores, o acesso precisa ser concedido. Concessões e consultas ficam no log de auditoria.</p>
        <ul className="divide-y divide-slate-800">
          {membros.map((m) => (
            <li key={m.operadorId} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <div>
                <p className="text-sm text-slate-100">{m.operador.nome}</p>
                <p className="text-xs text-slate-500">{m.operador.email}</p>
              </div>
              {m.papel === "ADMIN" ? <Selo>Administrador · acesso total</Selo> : <AcessoTimeline operadorId={m.operadorId} acesso={m.acessoTimeline} />}
            </li>
          ))}
        </ul>
      </Cartao>
    </main>
  );
}
