/**
 * Destinos da âncora externa (E1). Cada destino guarda a cabeça da cadeia fora do banco.
 *
 *  - log: linha JSON no stdout. No Azure vai para o Log Analytics, que a role dona do banco
 *    não alcança. Sempre ligado.
 *  - blob: Azure Blob com imutabilidade (WORM), gravado pela identidade gerenciada do coletor.
 *  - arquivo: JSONL local (desenvolvimento e demo).
 *
 * GW_ANCORA_DESTINOS=log,blob    GW_ANCORA_BLOB_URL=https://<conta>.blob.core.windows.net/<container>
 * GW_ANCORA_ARQUIVO=./ancoras.jsonl
 */
import { appendFile } from "node:fs/promises";
import { log } from "@/lib/log";
import { tokenIdentidadeGerenciada } from "@/lib/plataforma/identidade-gerenciada";
import { VERSAO_ANCORA, type DocumentoAncora } from "./documento";

export type NomeDestino = "log" | "blob" | "arquivo";

export interface DestinoAncora {
  nome: NomeDestino;
  gravar(doc: DocumentoAncora): Promise<void>;
}

export class ErroAncora extends Error {
  override name = "ErroAncora";
}

/** A cadeia mudou numa sequência já ancorada: sinal de reescrita do log (ou de restauração de backup). */
export class ErroAncoraDivergente extends ErroAncora {
  override name = "ErroAncoraDivergente";
}

// Só Azure público. Conta: 3 a 24 letras minúsculas e dígitos. Container: regra de nomes do Blob.
const URL_BLOB = /^https:\/\/([a-z0-9]{3,24})\.blob\.core\.windows\.net\/([a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,62})$/;
const VERSAO_API = "2023-11-03";
const RECURSO_STORAGE = "https://storage.azure.com/";
const TEMPO_LIMITE_MS = 15_000;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const destinoLog: DestinoAncora = {
  nome: "log",
  async gravar(doc) {
    log.info("âncora de auditoria", { ancora: doc });
  },
};

export function destinoArquivo(caminho: string): DestinoAncora {
  return {
    nome: "arquivo",
    async gravar(doc) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- caminho fixo da configuração do coletor (GW_ANCORA_ARQUIVO)
      await appendFile(caminho, `${JSON.stringify(doc)}\n`, { encoding: "utf8", mode: 0o600 });
    },
  };
}

export function validarUrlBlob(url: string): { conta: string; container: string } {
  const m = URL_BLOB.exec(url);
  if (!m?.[1] || !m[2]) throw new ErroAncora("GW_ANCORA_BLOB_URL precisa ser https://<conta>.blob.core.windows.net/<container>, sem barra final nem parâmetros");
  return { conta: m[1], container: m[2] };
}

/**
 * Blob imutável. Grava com `If-None-Match: *`: uma sequência ancorada nunca é sobrescrita.
 * Se já existe (o coletor caiu depois de gravar e antes de registrar), lê e compara o hash:
 * igual é sucesso; diferente é divergência e nada é registrado.
 *
 * Fala só com a conta de armazenamento configurada (host validado acima) e com o endpoint local
 * de identidade: não é tenant monitorado, por isso não passa pela allowlist somente leitura
 * (decisão registrada em docs/security-exceptions.md).
 */
export function destinoBlob(url: string, opcoes: { clientId?: string; fetchImpl?: typeof fetch; fetchIdentidade?: typeof fetch } = {}): DestinoAncora {
  const { conta, container } = validarUrlBlob(url);
  if (opcoes.clientId && !GUID.test(opcoes.clientId)) throw new ErroAncora("GW_AZURE_CLIENT_ID precisa ser um GUID");
  const cliente = clienteBlob(conta, container, opcoes);

  return {
    nome: "blob",
    async gravar(doc) {
      // Nome com sequência e hash: a listagem já mostra todos os pares (sequência, hash), e uma
      // âncora plantada com outro hash para a mesma sequência aparece como conflito (achado A2).
      // Organização (UUID), sequência (dígitos) e hash (hex) já validados pelo esquema.
      const nome = nomeDaAncora(doc);
      const resposta = await cliente.pedir("PUT", nome, {
        headers: { "x-ms-blob-type": "BlockBlob", "content-type": "application/json", "if-none-match": "*" },
        body: JSON.stringify(doc),
      });
      // 409/412: o mesmo nome (mesma sequência e mesmo hash) já existe; nada a fazer.
      if (resposta.status === 201 || resposta.status === 409 || resposta.status === 412) return;
      throw new ErroAncora(`o Blob recusou a gravação da âncora (HTTP ${resposta.status})`);
    },
  };
}

export function nomeDaAncora(doc: Pick<DocumentoAncora, "organizacaoId" | "seq" | "hash">): string {
  return `${doc.organizacaoId}/${doc.seq.padStart(20, "0")}-${doc.hash}.json`;
}

/** Cliente mínimo do Blob: host fixo, token da identidade gerenciada renovado a cada 30 minutos ou num 401. */
function clienteBlob(conta: string, container: string, opcoes: { clientId?: string; fetchImpl?: typeof fetch; fetchIdentidade?: typeof fetch }) {
  // eslint-disable-next-line no-restricted-globals -- único cliente HTTP da âncora, com host fixo (ver acima)
  const fetchImpl = opcoes.fetchImpl ?? fetch;
  const base = `https://${conta}.blob.core.windows.net/${container}`;
  let token: { valor: string; expira: number } | null = null;

  async function autorizacao(renovar = false): Promise<string> {
    if (renovar || !token || token.expira < Date.now()) {
      token = { valor: await tokenIdentidadeGerenciada(RECURSO_STORAGE, opcoes.clientId, opcoes.fetchIdentidade), expira: Date.now() + 30 * 60_000 };
    }
    return `Bearer ${token.valor}`;
  }

  /** `caminho`: nome do blob (já validado) ou "" para o container, mais parâmetros de consulta. */
  async function pedir(metodo: "GET" | "PUT", caminho: string, extra: { headers?: Record<string, string>; body?: string; consulta?: Record<string, string> } = {}): Promise<Response> {
    const alvo = new URL(caminho ? `${base}/${caminho}` : base);
    for (const [k, v] of Object.entries(extra.consulta ?? {})) alvo.searchParams.set(k, v);
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      const resposta = await fetchImpl(alvo.toString(), {
        method: metodo,
        headers: { ...(extra.headers ?? {}), "x-ms-version": VERSAO_API, authorization: await autorizacao(tentativa > 0) },
        ...(extra.body !== undefined ? { body: extra.body } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
      });
      if (resposta.status !== 401 || tentativa > 0) return resposta;
    }
    throw new ErroAncora("inalcançável");
  }

  return { pedir };
}

export interface LeituraBlob {
  /** Todas as âncoras do container, montadas a partir dos nomes (sequência e hash estão no nome). */
  ancoras: DocumentoAncora[];
  /** Sinais de adulteração no próprio armazenamento: sobrescrita (mais de uma versão), versão atual apagada, nome fora do padrão. */
  anomalias: string[];
}

const NOME_ANCORA = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(\d{20})-([0-9a-f]{64})\.json$/;

/**
 * Lê TODAS as âncoras do container, com todas as versões (achados A2 das duas revisões). A
 * sequência e o hash estão no nome, então a listagem basta, sem baixar cada blob: quem verifica
 * confere todas contra a cadeia recalculada, e duas âncoras com hashes diferentes para a mesma
 * sequência são falha. Nome com mais de uma versão (sobrescrita), sem versão atual (apagado) ou
 * fora do padrão é anomalia.
 */
/** Mais blobs que o teto pedido: volume anormal (âncoras são uma por hora por organização, no máximo). */
export class ErroAncoraVolume extends ErroAncora {}

const MAX_ANOMALIAS = 100;

export async function lerAncorasDoBlob(
  url: string,
  opcoes: { clientId?: string; fetchImpl?: typeof fetch; fetchIdentidade?: typeof fetch; prefixo?: string; maxBlobs?: number; cancelado?: () => boolean } = {},
): Promise<LeituraBlob> {
  const { conta, container } = validarUrlBlob(url);
  const cliente = clienteBlob(conta, container, opcoes);
  const porNome = new Map<string, { versoes: number; atual: boolean; modificado: string }>();
  const anomalias: string[] = [];
  let marcador = "";
  let vistos = 0;
  let anomaliasOmitidas = 0;
  const anomalia = (texto: string) => {
    if (anomalias.length < MAX_ANOMALIAS) anomalias.push(texto);
    else anomaliasOmitidas++;
  };
  for (let pagina = 0; pagina < 100_000; pagina++) {
    if (opcoes.cancelado?.()) throw new ErroAncora("leitura das âncoras cancelada (tempo limite)");
    const consulta: Record<string, string> = { restype: "container", comp: "list", include: "versions,deleted" };
    if (opcoes.prefixo) consulta.prefix = opcoes.prefixo;
    if (marcador) consulta.marker = marcador;
    const r = await cliente.pedir("GET", "", { consulta });
    if (!r.ok) throw new ErroAncora(`o Blob recusou a listagem das âncoras (HTTP ${r.status})`);
    const xml = await r.text();
    for (const bloco of xml.matchAll(/<Blob>([\s\S]*?)<\/Blob>/g)) {
      const corpo = bloco[1] ?? "";
      const nome = /<Name>([^<]*)<\/Name>/.exec(corpo)?.[1] ?? "";
      if (opcoes.maxBlobs !== undefined && ++vistos > opcoes.maxBlobs) throw new ErroAncoraVolume(`volume anormal no armazenamento da âncora (mais de ${opcoes.maxBlobs} blobs e versões)`);
      if (!NOME_ANCORA.test(nome)) {
        anomalia(`blob fora do padrão no container: ${nome.slice(0, 80)}`);
        continue;
      }
      const atual = /<IsCurrentVersion>true<\/IsCurrentVersion>/.test(corpo) && !/<Deleted>true<\/Deleted>/.test(corpo);
      const modificado = /<Last-Modified>([^<]*)<\/Last-Modified>/.exec(corpo)?.[1] ?? "";
      const e = porNome.get(nome) ?? { versoes: 0, atual: false, modificado };
      e.versoes++;
      e.atual ||= atual;
      if (modificado && (!e.modificado || Date.parse(modificado) < Date.parse(e.modificado))) e.modificado = modificado;
      porNome.set(nome, e);
    }
    marcador = /<NextMarker>([^<]*)<\/NextMarker>/.exec(xml)?.[1] ?? "";
    if (!marcador) break;
  }

  const ancoras: DocumentoAncora[] = [];
  for (const [nome, e] of porNome) {
    if (e.versoes > 1) anomalia(`a âncora ${nome} foi sobrescrita (${e.versoes} versões)`);
    if (!e.atual) anomalia(`a versão atual da âncora ${nome} foi apagada`);
    const m = NOME_ANCORA.exec(nome) as RegExpExecArray;
    const quando = Number.isNaN(Date.parse(e.modificado)) ? new Date(0).toISOString() : new Date(e.modificado).toISOString();
    ancoras.push({ versao: VERSAO_ANCORA, organizacaoId: m[1] as string, seq: BigInt(m[2] as string).toString(), hash: m[3] as string, cabecaEm: quando, exportadaEm: quando });
  }
  if (anomaliasOmitidas > 0) anomalias.push(`e mais ${anomaliasOmitidas} anomalia(s) no armazenamento da âncora`);
  return { ancoras, anomalias };
}

/** Monta os destinos a partir do ambiente. Configuração inválida falha na partida do coletor. */
export function destinosDoAmbiente(env: Record<string, string | undefined> = process.env): DestinoAncora[] {
  const nomes = new Set((env.GW_ANCORA_DESTINOS ?? "log").split(",").map((n) => n.trim()).filter(Boolean));
  nomes.add("log");
  const destinos: DestinoAncora[] = [];
  for (const nome of nomes) {
    if (nome === "log") destinos.push(destinoLog);
    else if (nome === "blob") {
      if (!env.GW_ANCORA_BLOB_URL) throw new ErroAncora("GW_ANCORA_DESTINOS inclui blob, mas GW_ANCORA_BLOB_URL está vazia");
      destinos.push(destinoBlob(env.GW_ANCORA_BLOB_URL, { clientId: env.GW_AZURE_CLIENT_ID || undefined }));
    } else if (nome === "arquivo") {
      if (!env.GW_ANCORA_ARQUIVO) throw new ErroAncora("GW_ANCORA_DESTINOS inclui arquivo, mas GW_ANCORA_ARQUIVO está vazia");
      destinos.push(destinoArquivo(env.GW_ANCORA_ARQUIVO));
    } else throw new ErroAncora(`destino de âncora desconhecido: ${nome.slice(0, 20)} (use log, blob ou arquivo)`);
  }
  return [...destinos.filter((d) => d.nome !== "log"), destinoLog];
}
