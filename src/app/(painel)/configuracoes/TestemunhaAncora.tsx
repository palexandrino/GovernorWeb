/**
 * Conferência independente da âncora (issue #52), renderizada à parte (Suspense): a tela de
 * Configurações não espera o Blob nem o recálculo da cadeia.
 */
import { CLASSE_LACUNA, dataHora, Selo } from "@/components/ui";
import { testemunhaDaOrganizacao } from "@/lib/ancora/testemunha-web";
import type { SituacaoTestemunha } from "@/lib/ancora/testemunha";

// Conferência feita pela própria web, direto no armazenamento imutável (issue #52).
const TESTEMUNHA = new Map<SituacaoTestemunha, { rotulo: string; classe?: string; texto: string }>(Object.entries({
  INDISPONIVEL: { rotulo: "Sem armazenamento externo", texto: "Este ambiente não tem o armazenamento imutável da âncora (desenvolvimento ou implantação sem coletor)." },
  SEM_REGISTROS: { rotulo: "Nada a conferir", texto: "Ainda não há registros nem âncoras desta organização." },
  PENDENTE: { rotulo: "Aguardando a primeira âncora", classe: CLASSE_LACUNA.get("ATENCAO"), texto: "A cadeia confere, e a primeira âncora ainda está dentro do prazo do coletor." },
  CONFERE: { rotulo: "Conferida pela web", classe: CLASSE_LACUNA.get("OK"), texto: "A web leu as âncoras direto do armazenamento imutável e recalculou a cadeia: tudo confere." },
  NAO_CONFERE: { rotulo: "Não confere", classe: CLASSE_LACUNA.get("CRITICO"), texto: "A conferência independente encontrou problema. Trate como incidente e rode a verificação completa." },
  FALHA_LEITURA: { rotulo: "Não foi possível conferir", classe: CLASSE_LACUNA.get("ATENCAO"), texto: "A web não conseguiu ler as âncoras ou a trilha agora. Isso não indica adulteração; tente de novo em alguns minutos." },
}) as [SituacaoTestemunha, { rotulo: string; classe?: string; texto: string }][]);

export default async function TestemunhaAncora({ organizacaoId }: { organizacaoId: string }) {
  const testemunho = await testemunhaDaOrganizacao(organizacaoId);
  const textoTestemunha = TESTEMUNHA.get(testemunho.situacao) ?? { rotulo: testemunho.situacao, texto: "" };
  return (
    <div className="mt-4 rounded-lg border border-slate-800 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-slate-300">Conferência independente (web, sem passar pelo coletor)</p>
        <Selo classe={textoTestemunha.classe}>{textoTestemunha.rotulo}</Selo>
      </div>
      <p className="mt-2 text-xs text-slate-400">{textoTestemunha.texto}</p>
      {testemunho.situacao !== "INDISPONIVEL" && (
        <p className="mt-1 text-xs text-slate-500">
          {testemunho.ancoras} âncora(s) no armazenamento{testemunho.maiorSeqAncorada ? `, a mais nova na sequência ${testemunho.maiorSeqAncorada}` : ""} · conferida em {dataHora(testemunho.conferidaEm)}
        </p>
      )}
      {testemunho.problemas.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-300">
          {testemunho.problemas.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
