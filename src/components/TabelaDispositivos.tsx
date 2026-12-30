import Link from "next/link";
import { Selo, Vazio, data } from "@/components/ui";
import { ROTULO_CONFORMIDADE, ROTULO_ORIGEM_DISPOSITIVO } from "@/lib/identidade/recursos";

export interface LinhaDispositivo {
  id: string;
  nome: string | null;
  sistema: string | null;
  versaoSistema: string | null;
  origem: string;
  vinculo: string | null;
  conformidade: string;
  gerenciado: boolean | null;
  criptografado: boolean | null;
  habilitado: boolean | null;
  ultimoContatoEm: Date | null;
  conectorNome: string;
  /** Pessoas ligadas ao device (só na lista geral). */
  pessoas?: { id: string; nome: string }[];
}

const COR_CONFORMIDADE = new Map([
  ["CONFORME", "border-emerald-700 bg-emerald-950/40 text-emerald-300"],
  ["NAO_CONFORME", "border-red-700 bg-red-950/40 text-red-300"],
]);

/** Sim/Não com destaque em vermelho quando o valor é o ruim (null = a fonte não informou). */
function SimNao({ valor, alertaSe }: { valor: boolean | null; alertaSe: boolean }) {
  if (valor === null) return <span className="text-slate-500">—</span>;
  return <span className={valor === alertaSe ? "text-red-300" : "text-slate-300"}>{valor ? "Sim" : "Não"}</span>;
}

/** Tabela de devices (Pessoa 360 e lista geral). Só leitura: não é MDM. */
export default function TabelaDispositivos({ itens, mostrarPessoas = false }: { itens: LinhaDispositivo[]; mostrarPessoas?: boolean }) {
  if (itens.length === 0) return <Vazio>Nenhum device vinculado.</Vazio>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-xs uppercase text-slate-500">
          <tr>
            <th className="py-2 pr-3 font-medium">Device</th>
            {mostrarPessoas ? <th className="py-2 pr-3 font-medium">Pessoa</th> : null}
            <th className="py-2 pr-3 font-medium">Origem</th>
            <th className="py-2 pr-3 font-medium">Conformidade</th>
            <th className="py-2 pr-3 font-medium">Criptografia</th>
            <th className="py-2 pr-3 font-medium">Gerenciado</th>
            <th className="py-2 font-medium">Último contato</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800">
          {itens.map((d) => (
            <tr key={d.id} className={d.habilitado === false ? "opacity-50" : ""}>
              <td className="py-2 pr-3">
                <p className="text-slate-100">{d.nome ?? "(sem nome)"}</p>
                <p className="text-xs text-slate-500">{[d.sistema, d.versaoSistema].filter(Boolean).join(" ")}{d.vinculo ? ` · ${d.vinculo}` : ""}{d.habilitado === false ? " · desabilitado" : ""}</p>
              </td>
              {mostrarPessoas ? (
                <td className="py-2 pr-3 text-xs">
                  {d.pessoas?.length ? d.pessoas.map((p) => <Link key={p.id} href={`/pessoas/${p.id}`} className="block text-slate-200 hover:underline">{p.nome}</Link>) : <span className="text-amber-300">Sem pessoa</span>}
                </td>
              ) : null}
              <td className="py-2 pr-3 text-xs text-slate-300">{ROTULO_ORIGEM_DISPOSITIVO.get(d.origem) ?? d.origem}<span className="block text-slate-500">{d.conectorNome}</span></td>
              <td className="py-2 pr-3"><Selo classe={COR_CONFORMIDADE.get(d.conformidade)}>{ROTULO_CONFORMIDADE.get(d.conformidade) ?? d.conformidade}</Selo></td>
              <td className="py-2 pr-3 text-xs"><SimNao valor={d.criptografado} alertaSe={false} /></td>
              <td className="py-2 pr-3 text-xs"><SimNao valor={d.gerenciado} alertaSe={false} /></td>
              <td className="py-2 text-xs text-slate-400">{d.ultimoContatoEm ? data(d.ultimoContatoEm) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
