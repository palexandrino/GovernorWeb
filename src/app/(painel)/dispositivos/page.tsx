import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import TabelaDispositivos from "@/components/TabelaDispositivos";
import { Cabecalho, Cartao } from "@/components/ui";

export const metadata: Metadata = { title: "Devices · GovernorWeb" };

const filtros = z.object({ ver: z.enum(["risco", "sem-pessoa"]).optional().catch(undefined) });

export default async function Dispositivos(props: PageProps<"/dispositivos">) {
  const sessao = await exigirSessao();
  const f = filtros.parse(await props.searchParams);

  const itens = await comOrganizacao(sessao, (tx) =>
    tx.dispositivo.findMany({
      where:
        f.ver === "risco"
          ? { habilitado: { not: false }, OR: [{ criptografado: false }, { conformidade: "NAO_CONFORME" }] }
          : f.ver === "sem-pessoa"
            ? { contas: { none: { conta: { pessoaId: { not: null } } } } }
            : {},
      orderBy: [{ conformidade: "desc" }, { nome: "asc" }],
      take: 500,
      include: {
        conector: { select: { nome: true } },
        contas: { include: { conta: { select: { pessoa: { select: { id: true, nomeExibicao: true } } } } } },
      },
    }),
  );

  const linhas = itens.map((d) => {
    const pessoas = new Map<string, string>();
    for (const v of d.contas) if (v.conta.pessoa) pessoas.set(v.conta.pessoa.id, v.conta.pessoa.nomeExibicao);
    return { ...d, conectorNome: d.conector.nome, pessoas: [...pessoas].map(([id, nome]) => ({ id, nome })) };
  });

  const aba = (rotulo: string, valor?: string) => (
    <Link href={valor ? `/dispositivos?ver=${valor}` : "/dispositivos"} className={`rounded-md border px-3 py-1.5 ${f.ver === valor ? "border-marca-500 text-white" : "border-slate-700 text-slate-400"}`}>
      {rotulo}
    </Link>
  );

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Cabecalho
        titulo="Devices"
        descricao="Inventário só leitura vindo do Entra ID, do Intune (opcional) e do Google Workspace, ligado à pessoa pelas contas. Não é MDM: nada é enviado aos aparelhos."
        acao={<div className="flex gap-2 text-xs">{aba("Todos")}{aba("Com risco", "risco")}{aba("Sem pessoa", "sem-pessoa")}</div>}
      />
      <Cartao titulo={`${linhas.length} device${linhas.length === 1 ? "" : "s"}`}>
        <TabelaDispositivos itens={linhas} mostrarPessoas />
      </Cartao>
    </main>
  );
}
