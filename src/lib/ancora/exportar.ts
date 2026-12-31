/**
 * Rotina do coletor que tira a cabeça da cadeia de auditoria do banco (âncora externa, E1).
 *
 * A cada rodada, para cada organização (as que a função do banco lista MAIS as que o coletor já
 * ancorou, para uma organização omitida pela função não sumir em silêncio):
 *  1. lê os registros brutos desde a última âncora conhecida ATÉ O FIM e recalcula a cadeia em
 *     Node, sem função do schema da aplicação: a cabeça é a do fim da leitura, não a que uma
 *     função diz (achado A1 da segunda revisão). Na primeira vez (ou depois de um reinício), lê
 *     desde o início e confere todas as âncoras externas conhecidas (achado A2). Corte, reescrita
 *     ou âncora conflitante viram divergência: log de erro com os hashes, nada é gravado;
 *  2. se a cabeça mudou, grava nos destinos duráveis (Blob, arquivo);
 *  3. sempre escreve a cabeça no log da plataforma (batimento por organização) e, no fim da
 *     rodada, um batimento geral. Os alertas do Azure Monitor esperam por essas linhas;
 *  4. registra a exportação no banco (só para a tela; não decide nada).
 */
import { cabecasAuditoria, lerLinhasAuditoria, registrarAncoraAuditoria, tipoTabelaAuditoria } from "@/lib/db/prisma";
import { log } from "@/lib/log";
import { montarDocumento } from "./documento";
import { ErroAncora, ErroAncoraDivergente, type DestinoAncora } from "./destinos";
import { conferirTrecho, HASH_INICIAL, LOTE_LINHAS, type EstadoCadeia, type LinhaAuditoria } from "./cadeia";

export interface DependenciasAncora {
  /** Organizações com registros (função do banco: só amplia a lista, não decide a cabeça). */
  organizacoes: () => Promise<string[]>;
  linhas: (organizacaoId: string, depoisDe: bigint, limite: number) => Promise<LinhaAuditoria[]>;
  tipoTabela: () => Promise<string | null>;
  registrar: (organizacaoId: string, seq: bigint, hash: Uint8Array, destinos: string[]) => Promise<void>;
  agora: () => Date;
}

const PADRAO: DependenciasAncora = {
  organizacoes: async () => (await cabecasAuditoria()).map((c) => c.organizacaoId),
  linhas: lerLinhasAuditoria,
  tipoTabela: tipoTabelaAuditoria,
  registrar: registrarAncoraAuditoria,
  agora: () => new Date(),
};

export interface ResultadoRodada {
  exportadas: number;
  inalteradas: number;
  falhas: number;
  divergencias: number;
}

type Situacao = "gravado" | "sem_mudanca" | "falhou";
interface Cabeca extends EstadoCadeia {
  criadoEm: string;
}

export class Ancorador {
  /** Última âncora externa por organização (base da conferência incremental). */
  private readonly ultimas = new Map<string, EstadoCadeia>();
  /** Âncoras externas conhecidas e ainda não conferidas contra a cadeia (carregadas na partida). */
  private readonly pendentesDeConferencia = new Map<string, Map<string, string>>();
  private readonly duraveis: DestinoAncora[];

  constructor(
    destinos: DestinoAncora[],
    private readonly dep: DependenciasAncora = PADRAO,
  ) {
    this.duraveis = destinos.filter((d) => d.nome !== "log");
  }

  /** Todas as âncoras externas conhecidas (lidas do Blob na partida): conferidas na primeira rodada. */
  carregar(ancoras: { organizacaoId: string; seq: string; hash: string }[]): void {
    for (const a of ancoras) {
      const m = this.pendentesDeConferencia.get(a.organizacaoId) ?? new Map<string, string>();
      const anterior = m.get(a.seq);
      // Duas âncoras com hashes diferentes para a mesma sequência: guarda um marcador que sempre diverge.
      m.set(a.seq, anterior && anterior !== a.hash ? "conflito" : a.hash);
      this.pendentesDeConferencia.set(a.organizacaoId, m);
    }
  }

  /** Lê da base até o fim, conferindo a cadeia e as âncoras pendentes. Lança ErroAncoraDivergente. */
  private async lerAteOFim(org: string, base: EstadoCadeia | undefined, conferir: Map<string, string> | undefined): Promise<Cabeca | null> {
    let estado: EstadoCadeia = base ?? { seq: 0n, hash: HASH_INICIAL };
    let criadoEm = "";
    if (base) {
      // A própria sequência da última âncora precisa continuar com o mesmo hash (reescrita sem registro novo).
      const [linha] = await this.dep.linhas(org, base.seq - 1n, 1);
      if (!linha || BigInt(linha.seq) !== base.seq) throw new ErroAncoraDivergente(`a sequência ${base.seq.toString()} ancorada fora do banco não existe mais: log cortado`);
      if (linha.hash !== base.hash) throw new ErroAncoraDivergente(`a sequência ${base.seq.toString()} ancorada fora do banco (hash ${base.hash}) tem outro hash na cadeia (${linha.hash}): log reescrito`);
    }
    const vistos = new Set<string>();
    for (;;) {
      const lote = await this.dep.linhas(org, estado.seq, LOTE_LINHAS);
      if (lote.length === 0) break;
      const r = conferirTrecho(estado, lote);
      if (!r.ok) {
        throw new ErroAncoraDivergente(
          base ? `a cadeia quebra na sequência ${r.quebra} depois da última âncora (${base.seq.toString()}): registro alterado ou log reescrito` : `a cadeia quebra na sequência ${r.quebra}`,
        );
      }
      for (const l of lote) {
        const esperado = conferir?.get(l.seq);
        if (esperado !== undefined) {
          if (esperado !== l.hash) throw new ErroAncoraDivergente(`a sequência ${l.seq} ancorada fora do banco (hash ${esperado}) tem outro hash na cadeia (${l.hash}): log reescrito ou âncora plantada`);
          vistos.add(l.seq);
        }
      }
      estado = r.estado;
      criadoEm = lote[lote.length - 1]?.criado_em ?? criadoEm;
      if (lote.length < LOTE_LINHAS) break;
    }
    if (base && estado.seq === base.seq && estado.hash === base.hash) return { ...estado, criadoEm: "" };
    if (base && estado.seq < base.seq) throw new ErroAncoraDivergente(`a cadeia termina na sequência ${estado.seq.toString()}, antes da última âncora (${base.seq.toString()}): log cortado`);
    for (const seq of conferir?.keys() ?? []) {
      if (!vistos.has(seq)) throw new ErroAncoraDivergente(`a sequência ${seq} ancorada fora do banco não existe mais: log cortado`);
    }
    return estado.seq === 0n ? null : { ...estado, criadoEm };
  }

  async rodada(): Promise<ResultadoRodada> {
    const r: ResultadoRodada = { exportadas: 0, inalteradas: 0, falhas: 0, divergencias: 0 };
    const tipo = await this.dep.tipoTabela();
    if (tipo !== "r") {
      r.divergencias++;
      log.erro("divergência na cadeia de auditoria", { motivo: `registro_auditoria não é tabela comum (tipo ${tipo ?? "ausente"})` });
      return r;
    }
    const orgs = new Set([...(await this.dep.organizacoes()), ...this.ultimas.keys(), ...this.pendentesDeConferencia.keys()]);
    for (const org of [...orgs].sort()) {
      const anterior = this.ultimas.get(org);
      const conferir = this.pendentesDeConferencia.get(org);
      let cabeca: Cabeca | null;
      try {
        // Âncoras da partida ainda não conferidas: lê desde o início e confere todas.
        cabeca = await this.lerAteOFim(org, conferir ? undefined : anterior, conferir);
      } catch (erro) {
        if (erro instanceof ErroAncoraDivergente) {
          r.divergencias++;
          log.erro("divergência na cadeia de auditoria", { organizacaoId: org, motivo: erro.message, ancoradaSeq: anterior?.seq.toString() ?? null, ancoradaHash: anterior?.hash ?? null });
        } else {
          r.falhas++;
          log.erro("falha ao ancorar a cadeia de auditoria", { organizacaoId: org, destino: "banco", erro: erro instanceof Error ? erro.name : "desconhecido" });
        }
        continue;
      }
      if (conferir) {
        this.pendentesDeConferencia.delete(org);
        // Base para as próximas rodadas: a maior âncora externa conhecida (já conferida).
        const maior = [...conferir.entries()].sort(([a], [b]) => (BigInt(a) < BigInt(b) ? 1 : -1))[0];
        if (maior) this.ultimas.set(org, { seq: BigInt(maior[0]), hash: maior[1] });
      }
      if (!cabeca) continue;
      const base = this.ultimas.get(org);
      const mudou = !base || base.seq !== cabeca.seq;
      if (!mudou) {
        // Batimento por organização, mesmo sem mudança.
        const agora = this.dep.agora();
        const batimento = montarDocumento({ organizacaoId: org, seq: cabeca.seq, hash: Buffer.from(cabeca.hash, "hex"), cabecaEm: agora }, agora);
        log.info("âncora de auditoria", { ancora: batimento, destinos: Object.fromEntries(this.duraveis.map((d) => [d.nome, "sem_mudanca"])) });
        r.inalteradas++;
        continue;
      }

      const doc = montarDocumento({ organizacaoId: org, seq: cabeca.seq, hash: Buffer.from(cabeca.hash, "hex"), cabecaEm: new Date(cabeca.criadoEm) }, this.dep.agora());
      const situacao: Record<string, Situacao> = {};
      for (const d of this.duraveis) {
        try {
          await d.gravar(doc);
          situacao[d.nome] = "gravado";
        } catch (erro) {
          situacao[d.nome] = "falhou";
          log.erro("falha ao ancorar a cadeia de auditoria", {
            organizacaoId: org,
            seq: doc.seq,
            destino: d.nome,
            erro: erro instanceof Error ? erro.name : "desconhecido",
            // Só as mensagens próprias da âncora: nunca texto devolvido por terceiros.
            ...(erro instanceof ErroAncora ? { motivo: erro.message } : {}),
          });
        }
      }
      // A cabeça vai para o log mesmo se um destino durável falhou.
      log.info("âncora de auditoria", { ancora: doc, destinos: situacao });
      if (Object.values(situacao).includes("falhou")) {
        r.falhas++;
        continue;
      }
      this.ultimas.set(org, { seq: cabeca.seq, hash: cabeca.hash });
      r.exportadas++;
      try {
        await this.dep.registrar(org, cabeca.seq, Buffer.from(cabeca.hash, "hex"), ["log", ...this.duraveis.map((d) => d.nome)]);
      } catch (erro) {
        log.aviso("âncora gravada fora do banco, mas não registrada para a tela", { organizacaoId: org, erro: erro instanceof Error ? erro.name : "desconhecido" });
      }
    }
    // Batimento geral (alerta de coletor parado), mesmo numa instalação sem nenhum registro.
    log.info("batimento da âncora de auditoria", { batimento: "gw-ancora-v1", organizacoes: orgs.size, ...r });
    return r;
  }
}
