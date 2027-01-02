import type { Metadata } from "next";
import { exigirSessao } from "@/lib/sessao";
import { comOrganizacao } from "@/lib/db/prisma";
import { Cabecalho, Cartao, CLASSE_LACUNA, dataHora, Selo } from "@/components/ui";
import { situacaoAncora, type SituacaoAncora } from "@/lib/ancora/estado";
import { Suspense } from "react";
import TestemunhaAncora from "./TestemunhaAncora";
import Retencao from "./Retencao";
import AcessoTimeline from "./AcessoTimeline";
import TokensApi, { type TokenListado } from "./TokensApi";
import { resumoAlertas } from "@/lib/drift/consulta";

const ROTULO_CANAL = new Map([
  ["WEBHOOK", "Webhook"],
  ["EMAIL", "E-mail"],
  ["SENTINEL", "Microsoft Sentinel"],
  ["SYSLOG", "Syslog (CEF)"],
  ["JIRA", "Jira"],
  ["SERVICENOW", "ServiceNow"],
]);

export const metadata: Metadata = { title: "Configurações · GovernorWeb" };

const ANCORA = new Map<SituacaoAncora, { rotulo: string; classe?: string; texto: string }>(Object.entries({
  SEM_REGISTROS: { rotulo: "Sem registros", texto: "A trilha de auditoria desta organização ainda está vazia." },
  EM_DIA: { rotulo: "Âncora em dia", classe: CLASSE_LACUNA.get("OK"), texto: "A cabeça atual da cadeia já está guardada fora do banco." },
  PENDENTE: { rotulo: "Aguardando a próxima rodada", classe: CLASSE_LACUNA.get("ATENCAO"), texto: "Há registros novos. O coletor exporta a cabeça da cadeia na próxima rodada (padrão: a cada hora)." },
  DIVERGENTE: {
    rotulo: "Trilha divergente da âncora",
    classe: CLASSE_LACUNA.get("CRITICO"),
    texto: "A trilha no banco não bate com a última âncora registrada (registro cortado, restaurado de backup ou reescrito). Rode a verificação contra as âncoras externas e trate como incidente.",
  },
  ATRASADA: {
    rotulo: "Âncora atrasada",
    classe: CLASSE_LACUNA.get("CRITICO"),
    texto: "Há registros sem âncora externa há mais de 3 horas. Confira se o coletor está rodando e o log dele (falha ao ancorar).",
  },
}) as [SituacaoAncora, { rotulo: string; classe?: string; texto: string }][]);

export default async function Configuracoes() {
  const sessao = await exigirSessao("ADMIN");
  const { org, membros, cabeca, ancora, primeiroPendente, naSeqAncorada, tokens, alertas } = await comOrganizacao(sessao, async (tx) => {
    const cabeca = await tx.registroAuditoria.findFirst({ orderBy: { seq: "desc" }, select: { seq: true, criadoEm: true } });
    const ancora = await tx.auditoriaAncora.findFirst({ orderBy: [{ seq: "desc" }, { exportadaEm: "desc" }], select: { seq: true, hash: true, exportadaEm: true, destinos: true } });
    const naSeqAncorada = ancora ? await tx.registroAuditoria.findFirst({ where: { seq: ancora.seq }, select: { hash: true } }) : null;
    const primeiroPendente = await tx.registroAuditoria.findFirst({
      where: { seq: { gt: ancora?.seq ?? 0n } },
      orderBy: { seq: "asc" },
      select: { criadoEm: true },
    });
    return {
      org: await tx.organizacao.findUniqueOrThrow({ where: { id: sessao.organizacaoId }, select: { retencaoEventosDias: true } }),
      membros: await tx.membro.findMany({ include: { operador: { select: { nome: true, email: true } } }, orderBy: { criadoEm: "asc" } }),
      cabeca,
      ancora,
      primeiroPendente,
      naSeqAncorada,
      tokens: await tx.tokenApi.findMany({
        orderBy: { criadoEm: "desc" },
        take: 50,
        select: { id: true, nome: true, prefixo: true, criadoEm: true, expiraEm: true, revogadoEm: true, ultimoUsoEm: true, criador: { select: { nome: true } } },
      }),
      alertas: await resumoAlertas(tx),
    };
  });
  const totalAlertas = alertas.reduce((a, c) => a + c.enviados + c.pendentes + c.desistidos, 0);
  const algumDesistido = alertas.some((c) => c.desistidos > 0);
  const agora = new Date();
  const tokensListados: TokenListado[] = tokens.map((t) => ({
    id: t.id,
    nome: t.nome,
    prefixo: t.prefixo,
    // Quem saiu da organização deixa de ser visível pela RLS (o token dele já foi revogado pelo banco).
    criadoPor: t.criador?.nome ?? "ex-membro",
    criadoEm: t.criadoEm.toISOString(),
    expiraEm: t.expiraEm.toISOString(),
    ultimoUsoEm: t.ultimoUsoEm?.toISOString() ?? null,
    situacao: t.revogadoEm ? "REVOGADO" : t.expiraEm <= agora ? "VENCIDO" : "ATIVO",
  }));
  const hex = (b: Uint8Array | null | undefined) => (b ? Buffer.from(b).toString("hex") : null);
  const situacao = situacaoAncora({
    cabecaSeq: cabeca?.seq ?? null,
    ancoraSeq: ancora?.seq ?? null,
    ancoraHash: hex(ancora?.hash),
    hashAtualNaSeqAncorada: hex(naSeqAncorada?.hash),
    primeiroPendenteEm: primeiroPendente?.criadoEm ?? null,
    agora,
  });
  const textoAncora = ANCORA.get(situacao) ?? { rotulo: situacao, texto: "" };

  return (
    <main className="mx-auto max-w-4xl space-y-6 px-6 py-10">
      <Cabecalho titulo="Configurações" descricao="Privacidade da timeline (LGPD), quem pode consultá-la, a integridade da trilha de auditoria e a integração com o GRCWeb." />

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

      <Cartao titulo="Integridade da trilha de auditoria" acao={<Selo classe={textoAncora.classe}>{textoAncora.rotulo}</Selo>}>
        <p className="text-sm text-slate-300">{textoAncora.texto}</p>
        <dl className="mt-3 grid gap-2 text-xs text-slate-400 sm:grid-cols-3">
          <div>
            <dt className="text-slate-500">Registros na cadeia</dt>
            <dd className="text-slate-200">{cabeca ? cabeca.seq.toString() : "0"}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Última âncora externa</dt>
            <dd className="text-slate-200">{ancora ? `sequência ${ancora.seq.toString()} · ${dataHora(ancora.exportadaEm)}` : "nenhuma"}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Destinos</dt>
            <dd className="text-slate-200">{ancora ? ancora.destinos.join(", ") : "—"}</dd>
          </div>
        </dl>
        {/* Não segura a tela: a conferência lê o Blob e recalcula a cadeia (até 8 s, com cache). */}
        <Suspense fallback={<p className="mt-4 rounded-lg border border-slate-800 p-3 text-xs text-slate-500">Conferindo a trilha direto no armazenamento imutável…</p>}>
          <TestemunhaAncora organizacaoId={sessao.organizacaoId} />
        </Suspense>
        <p className="mt-3 text-xs text-slate-500">
          Cada registro leva o hash do anterior, e o coletor guarda a cabeça da cadeia fora do banco (log da plataforma e armazenamento imutável). O selo do alto lê o próprio banco; a conferência independente lê as âncoras direto do armazenamento, com a identidade da web e só leitura, e recalcula a cadeia sem funções do banco. A prova também contra quem administra o banco inteiro continua sendo <code className="text-slate-300">npm run auditoria:verificar</code> com as âncoras guardadas fora (docs/implantacao-azure.md).
        </p>
      </Cartao>

      <Cartao titulo="Alertas e integrações de saída" acao={totalAlertas ? <Selo classe={algumDesistido ? CLASSE_LACUNA.get("CRITICO") : CLASSE_LACUNA.get("OK")}>{algumDesistido ? "Há alertas que não chegaram" : "Entregando"}</Selo> : <Selo>Sem alertas na fila</Selo>}>
        {alertas.length ? (
          <div className="overflow-x-auto">
            <p className="mb-2 text-xs text-slate-500">Últimos 30 dias. Um alerta desiste depois de 5 tentativas, e expira se passar 24 horas sem entrega.</p>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500">
                  <th className="py-2 pr-4 font-normal">Canal</th>
                  <th className="py-2 pr-4 font-normal">Enviados</th>
                  <th className="py-2 pr-4 font-normal">Em nova tentativa</th>
                  <th className="py-2 pr-4 font-normal">Desistidos</th>
                  <th className="py-2 pr-4 font-normal">Último envio</th>
                  <th className="py-2 font-normal">Último erro</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {alertas.map((c) => (
                  <tr key={c.canal}>
                    <td className="whitespace-nowrap py-2 pr-4 text-slate-200">{ROTULO_CANAL.get(c.canal) ?? c.canal}</td>
                    <td className="py-2 pr-4 tabular-nums text-slate-200">{c.enviados}</td>
                    <td className="py-2 pr-4 tabular-nums text-slate-200">{c.pendentes}</td>
                    <td className={`py-2 pr-4 tabular-nums ${c.desistidos ? "text-red-300" : "text-slate-200"}`}>{c.desistidos}</td>
                    <td className="whitespace-nowrap py-2 pr-4 text-slate-300">{c.ultimoEnvio ? dataHora(c.ultimoEnvio) : "—"}</td>
                    <td className="py-2 text-xs text-slate-400">
                      {c.parados ? <span className="text-amber-300">{c.parados} parado(s) há mais de 24 h: canal desligado no coletor? </span> : null}
                      {c.ultimaFalha ? `${c.ultimaFalha.ultimoErro} (${c.ultimaFalha.tentativas} tentativa(s))` : c.parados ? null : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <p className="mt-3 text-xs text-slate-500">
          Detecções e mudanças a partir da severidade configurada (padrão: alta) saem por webhook (com o campo <code className="text-slate-300">text</code> que o Teams e o Slack mostram e assinatura HMAC-SHA256), e-mail, Microsoft Sentinel, syslog em CEF sobre TLS, Jira ou ServiceNow, cada canal com fila e tentativas próprias. O alerta não leva dado pessoal: só o tipo, a severidade, o id e o link para esta tela. Endereços e credenciais ficam no ambiente do coletor (Key Vault), nunca no banco; ver docs/alertas.md.
        </p>
      </Cartao>

      <Cartao titulo="Integração com o GRCWeb (tokens de API)">
        <p className="mb-3 text-xs text-slate-400">
          O GRCWeb lê as métricas desta organização (contagens e percentuais, sem dados de pessoas) em <code className="text-slate-300">GET /api/v1/metricas</code> com um token só leitura. O token aparece uma vez, vence sozinho, pode ser revogado a qualquer momento e para de valer se quem o criou deixar de ser administrador. Cada consulta de métricas fica na trilha de auditoria.
        </p>
        <TokensApi tokens={tokensListados} />
      </Cartao>
    </main>
  );
}
