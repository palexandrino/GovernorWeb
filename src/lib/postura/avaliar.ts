/**
 * Recalcula a postura da organização e grava as constatações.
 * Constatação que deixou de aparecer é marcada como resolvida (com data);
 * a que volta a aparecer é reaberta.
 */
import type { TransacaoOrganizacao } from "@/lib/db/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { avaliarPostura, avaliarRecursos } from "./regras";
import { constatacoesDevOps } from "@/lib/identidade/devops-entra";
import { avaliarTenants } from "./tenant";
import type { ConfiguracaoTenant } from "@/lib/coleta/tipos";

/** Valores de `clientAppUsed` do Entra que indicam autenticação legada (básica). */
export const CLIENTES_LEGADOS = [
  "Exchange ActiveSync",
  "IMAP4",
  "POP3",
  "SMTP",
  "Authenticated SMTP",
  "Exchange Web Services",
  "MAPI Over HTTP",
  "Offline Address Book",
  "Outlook Anywhere (RPC over HTTP)",
  "AutoDiscover",
  "Reporting Web Services",
  "Universal Outlook",
  "Other clients",
] as const;

export async function recalcularPostura(
  tx: TransacaoOrganizacao,
  organizacaoId: string,
  agora = new Date(),
  contasEmConflito: ReadonlySet<string> = new Set(),
) {
  const contas = await tx.conta.findMany({
    select: {
      id: true,
      conectorId: true,
      pessoaId: true,
      login: true,
      nomeExibicao: true,
      tipo: true,
      habilitada: true,
      removidaEm: true,
      ultimoLoginEm: true,
      criadaNaOrigemEm: true,
      mfaRegistrado: true,
      mfaResistentePhishing: true,
      conector: { select: { tipo: true } },
      papeis: { select: { papelIdExterno: true, papelNome: true, atribuicao: true, privilegiado: true } },
      _count: { select: { licencas: true } },
    },
  });

  // Só contagens (função do banco), sem ler eventos: não depende da permissão de timeline.
  const desde = new Date(agora.getTime() - 30 * 86_400_000);
  const legados = await tx.$queryRaw<{ conta_id: string; n: bigint }[]>`
    SELECT conta_id, n FROM evento_contar_logins_legados(${[...CLIENTES_LEGADOS]}::text[], ${desde})`;
  const legadosPorConta = new Map(legados.map((l) => [l.conta_id, Number(l.n)]));

  // Fase 1b: credenciais de aplicativos e devices (com a primeira conta ligada, para apontar a pessoa).
  const aplicativos = await tx.aplicativo.findMany({
    select: { id: true, conectorId: true, nome: true, tipo: true, donos: true, credenciais: { select: { idExterno: true, tipo: true, nome: true, inicio: true, fim: true } } },
  });
  const dispositivos = await tx.dispositivo.findMany({
    select: {
      id: true,
      conectorId: true,
      nome: true,
      gerenciado: true,
      habilitado: true,
      criptografado: true,
      conformidade: true,
      ultimoContatoEm: true,
      contas: { where: { conta: { removidaEm: null } }, orderBy: { contaId: "asc" }, take: 1, select: { conta: { select: { id: true, pessoaId: true } } } },
    },
  });

  // M7: configuração de cada tenant (retrato mais recente por conector).
  const retratos = await tx.configuracaoTenant.findMany({ select: { conectorId: true, dados: true } });
  const tenant = avaliarTenants(retratos.map((x) => ({ conectorId: x.conectorId, dados: x.dados as unknown as ConfiguracaoTenant })), agora);

  const calculadas = [
    ...avaliarPostura(
      contas.map((c) => ({ ...c, conectorTipo: c.conector.tipo, licencas: c._count.licencas, loginsLegados: legadosPorConta.get(c.id) ?? 0, conflitoUnificacao: contasEmConflito.has(c.id) })),
      agora,
    ),
    ...avaliarRecursos(
      aplicativos,
      dispositivos.map(({ contas: ligadas, ...d }) => ({ ...d, contaId: ligadas[0]?.conta.id ?? null, pessoaId: ligadas[0]?.conta.pessoaId ?? null })),
      agora,
    ),
    ...(await constatacoesDevOps(tx)),
    ...tenant.constatacoes,
  ];

  for (const k of calculadas) {
    await tx.constatacao.upsert({
      where: { organizacaoId_regra_chave: { organizacaoId, regra: k.regra, chave: k.chave } },
      create: {
        organizacaoId,
        regra: k.regra,
        chave: k.chave,
        severidade: k.severidade,
        titulo: k.titulo.slice(0, 300),
        pessoaId: k.pessoaId,
        contaId: k.contaId,
        conectorId: k.conectorId,
        detalhes: k.detalhes as Prisma.InputJsonValue,
        primeiraVezEm: agora,
        ultimaVezEm: agora,
      },
      update: {
        severidade: k.severidade,
        titulo: k.titulo.slice(0, 300),
        pessoaId: k.pessoaId,
        detalhes: k.detalhes as Prisma.InputJsonValue,
        ultimaVezEm: agora,
        resolvidaEm: null,
      },
    });
  }

  const atuais = new Set(calculadas.map((k) => `${k.regra}|${k.chave}`));
  // Regra de tenant não avaliada (parte do retrato sem permissão ou licença): a constatação aberta fica.
  const naoAvaliadas = new Set(tenant.naoAvaliadas.map((n) => `${n.regra}|${n.conectorId}`));
  const abertas = await tx.constatacao.findMany({ where: { resolvidaEm: null }, select: { id: true, regra: true, chave: true, conectorId: true } });
  const resolver = abertas.filter((a) => !atuais.has(`${a.regra}|${a.chave}`) && !naoAvaliadas.has(`${a.regra}|${a.conectorId}`)).map((a) => a.id);
  if (resolver.length) await tx.constatacao.updateMany({ where: { id: { in: resolver } }, data: { resolvidaEm: agora } });

  return { abertas: calculadas.length, resolvidas: resolver.length };
}
