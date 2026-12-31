import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { extrairAncoras, montarDocumento, type DocumentoAncora } from "./documento";
import { destinoBlob, destinosDoAmbiente, ErroAncora, validarUrlBlob } from "./destinos";
import { situacaoAncora, LIMITE_ATRASO_ANCORA_MS } from "./estado";

vi.mock("server-only", () => ({}));

const ORG = randomUUID();
const doc = (seq = "7", hash = "ab".repeat(32)): DocumentoAncora =>
  montarDocumento({ organizacaoId: ORG, seq: BigInt(seq), hash: Buffer.from(hash, "hex"), cabecaEm: new Date("2027-01-02T10:00:00Z") }, new Date("2027-01-02T11:00:00Z"));

describe("documento da âncora", () => {
  it("monta o formato versionado, com sequência em texto e hash em hexadecimal", () => {
    expect(doc()).toEqual({ versao: "gw-ancora-v1", organizacaoId: ORG, seq: "7", hash: "ab".repeat(32), cabecaEm: "2027-01-02T10:00:00.000Z", exportadaEm: "2027-01-02T11:00:00.000Z" });
  });

  it("lê JSONL, linha de log do coletor e array; ignora o que não é âncora e conta as malformadas", () => {
    const linhaLog = JSON.stringify({ momento: "x", nivel: "info", mensagem: "âncora de auditoria", contexto: { ancora: doc("8") } });
    const texto = [JSON.stringify(doc("7")), linhaLog, "TimeGenerated,Log", JSON.stringify({ mensagem: "outra coisa" }), JSON.stringify({ ...doc("9"), hash: "xyz" })].join("\n");
    const r = extrairAncoras(texto);
    expect(r.ancoras.map((a) => a.seq)).toEqual(["7", "8"]);
    expect(r.invalidas).toBe(1);
    expect(extrairAncoras(JSON.stringify([doc("1"), doc("2")])).ancoras).toHaveLength(2);
    // Export do Log Analytics: a linha de log vem como texto dentro de um campo.
    const exportLa = JSON.stringify([{ TimeGenerated: "x", Log_s: linhaLog }, { TimeGenerated: "y", Log_s: "texto solto" }]);
    expect(extrairAncoras(exportLa).ancoras.map((a) => a.seq)).toEqual(["8"]);
  });
});

describe("destinos", () => {
  it("aceita só URL de Blob do Azure público, sem barra final nem parâmetros", () => {
    expect(validarUrlBlob("https://gwancora123.blob.core.windows.net/ancora-auditoria")).toEqual({ conta: "gwancora123", container: "ancora-auditoria" });
    for (const ruim of [
      "http://gwancora123.blob.core.windows.net/ancora-auditoria",
      "https://gwancora123.blob.core.windows.net/ancora-auditoria/",
      "https://gwancora123.blob.core.windows.net/ancora-auditoria?sv=2022",
      "https://evil.example.com/ancora-auditoria",
      "https://gwancora123.blob.core.windows.net.evil.com/a",
      "https://GW.blob.core.windows.net/ancora",
    ]) {
      expect(() => validarUrlBlob(ruim)).toThrow(ErroAncora);
    }
  });

  it("monta pelo ambiente, sempre com o log por último, e falha com configuração incompleta", () => {
    expect(destinosDoAmbiente({}).map((d) => d.nome)).toEqual(["log"]);
    expect(destinosDoAmbiente({ GW_ANCORA_DESTINOS: "log,arquivo", GW_ANCORA_ARQUIVO: "/tmp/a.jsonl" }).map((d) => d.nome)).toEqual(["arquivo", "log"]);
    expect(destinosDoAmbiente({ GW_ANCORA_DESTINOS: "blob", GW_ANCORA_BLOB_URL: "https://conta1.blob.core.windows.net/ancora" }).map((d) => d.nome)).toEqual(["blob", "log"]);
    expect(() => destinosDoAmbiente({ GW_ANCORA_DESTINOS: "blob" })).toThrow(/GW_ANCORA_BLOB_URL/);
    expect(() => destinosDoAmbiente({ GW_ANCORA_DESTINOS: "ftp" })).toThrow(/desconhecido/);
    expect(() => destinosDoAmbiente({ GW_ANCORA_DESTINOS: "blob", GW_ANCORA_BLOB_URL: "https://conta1.blob.core.windows.net/ancora", GW_AZURE_CLIENT_ID: "nao-guid" })).toThrow(/GUID/);
  });

  function blobFalso(respostas: Response[]) {
    const chamadas: { url: string; init: RequestInit }[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      chamadas.push({ url: String(url), init: init ?? {} });
      return respostas.shift() ?? new Response(null, { status: 500 });
    }) as unknown as typeof fetch;
    const fetchIdentidade = vi.fn(async () => Response.json({ access_token: "tk" })) as unknown as typeof fetch;
    process.env.IDENTITY_ENDPOINT = "http://localhost:42356/msi/token";
    process.env.IDENTITY_HEADER = "h";
    const destino = destinoBlob("https://conta1.blob.core.windows.net/ancora", { fetchImpl, fetchIdentidade, clientId: "11111111-2222-3333-4444-555555555555" });
    return { destino, chamadas, fetchIdentidade };
  }

  it("grava com If-None-Match e token da identidade gerenciada para o Storage, sem chave compartilhada", async () => {
    const { destino, chamadas, fetchIdentidade } = blobFalso([new Response(null, { status: 201 }), new Response(null, { status: 201 })]);
    await destino.gravar(doc());
    await destino.gravar(doc("8"));
    expect(chamadas[0]?.url).toBe(`https://conta1.blob.core.windows.net/ancora/${ORG}/00000000000000000007-${"ab".repeat(32)}.json`);
    expect(chamadas[0]?.init.method).toBe("PUT");
    expect(chamadas[0]?.init.headers).toMatchObject({ "if-none-match": "*", "x-ms-blob-type": "BlockBlob", authorization: "Bearer tk" });
    // Token pedido uma vez, com a audiência do Storage e a identidade do coletor.
    expect(fetchIdentidade).toHaveBeenCalledTimes(1);
    const urlToken = new URL(String((fetchIdentidade as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]?.[0]));
    expect(urlToken.searchParams.get("resource")).toBe("https://storage.azure.com/");
    expect(urlToken.searchParams.get("client_id")).toBe("11111111-2222-3333-4444-555555555555");
  });

  it("nome com sequência e hash; já existir (409/412) é sucesso; outro erro é falha", async () => {
    const existe = blobFalso([new Response(null, { status: 409 })]);
    await expect(existe.destino.gravar(doc())).resolves.toBeUndefined();
    expect(existe.chamadas[0]?.url).toBe(`https://conta1.blob.core.windows.net/ancora/${ORG}/00000000000000000007-${"ab".repeat(32)}.json`);
    expect(existe.chamadas).toHaveLength(1);
    const negado = blobFalso([new Response(null, { status: 403 }), new Response(null, { status: 403 })]);
    await expect(negado.destino.gravar(doc())).rejects.toThrow(/HTTP 403/);
  });

  it("401 renova o token uma vez e repete o pedido", async () => {
    const { destino, chamadas, fetchIdentidade } = blobFalso([new Response(null, { status: 401 }), new Response(null, { status: 201 })]);
    await destino.gravar(doc());
    expect(chamadas).toHaveLength(2);
    expect(fetchIdentidade).toHaveBeenCalledTimes(2);
  });
});

describe("leitura das âncoras no Blob", () => {
  const H1 = "ab".repeat(32);
  const H2 = "cd".repeat(32);
  function listagem(blobs: { nome: string; versao: string; atual?: boolean; apagado?: boolean }[], proximo = "") {
    const itens = blobs
      .map((b) => `<Blob><Name>${b.nome}</Name><VersionId>${b.versao}</VersionId>${b.atual ? "<IsCurrentVersion>true</IsCurrentVersion>" : ""}${b.apagado ? "<Deleted>true</Deleted>" : ""}<Properties><Last-Modified>Sat, 02 Jan 2027 10:00:00 GMT</Last-Modified></Properties></Blob>`)
      .join("");
    return `<EnumerationResults><Blobs>${itens}</Blobs><NextMarker>${proximo}</NextMarker></EnumerationResults>`;
  }

  async function ler(paginas: string[], extra: { maxBlobs?: number; cancelado?: () => boolean } = {}) {
    process.env.IDENTITY_ENDPOINT = "http://localhost:42356/msi/token";
    process.env.IDENTITY_HEADER = "h";
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response(paginas.shift() ?? listagem([]));
    }) as unknown as typeof fetch;
    const leitura = await (await import("./destinos")).lerAncorasDoBlob("https://conta1.blob.core.windows.net/ancora", { fetchImpl, fetchIdentidade: (async () => Response.json({ access_token: "tk" })) as unknown as typeof fetch, ...extra });
    return { leitura, urls };
  }

  it("pagina com versões e devolve TODAS as âncoras, montadas pelo nome, sem baixar nenhum blob", async () => {
    const { leitura, urls } = await ler([
      listagem([{ nome: `${ORG}/00000000000000000007-${H1}.json`, versao: "v1", atual: true }], "m2"),
      listagem([{ nome: `${ORG}/00000000000000000009-${H2}.json`, versao: "v2", atual: true }]),
    ]);
    expect(leitura.anomalias).toEqual([]);
    expect(leitura.ancoras.map((a) => [a.seq, a.hash])).toEqual([["7", H1], ["9", H2]]);
    expect(leitura.ancoras[0]?.exportadaEm).toBe("2027-01-02T10:00:00.000Z");
    expect(urls.every((u) => u.includes("comp=list"))).toBe(true);
    expect(urls.some((u) => u.includes("include=versions%2Cdeleted") && u.includes("marker=m2"))).toBe(true);
  });

  it("teto de blobs: volume anormal falha cedo; muitas anomalias são resumidas; cancelamento para entre páginas", async () => {
    const { ErroAncoraVolume } = await import("./destinos");
    const muitos = Array.from({ length: 30 }, (_, i) => ({ nome: `${ORG}/${String(i + 1).padStart(20, "0")}-${H1}.json`, versao: `v${i}`, atual: true }));
    await expect(ler([listagem(muitos)], { maxBlobs: 10 })).rejects.toBeInstanceOf(ErroAncoraVolume);
    const lixo = Array.from({ length: 150 }, (_, i) => ({ nome: `lixo-${i}.txt`, versao: `x${i}`, atual: true }));
    const { leitura } = await ler([listagem(lixo)]);
    expect(leitura.anomalias).toHaveLength(101);
    expect(leitura.anomalias.at(-1)).toMatch(/e mais 50 anomalia/);
    await expect(ler([listagem(muitos.slice(0, 1), "m2")], { cancelado: () => true })).rejects.toThrow(/cancelada/);
  });

  it("sobrescrita, versão atual apagada e nome fora do padrão viram anomalia; âncora plantada aparece junto das legítimas", async () => {
    const nome = `${ORG}/00000000000000000009-${H1}.json`;
    const { leitura } = await ler([
      listagem([
        { nome, versao: "v1" },
        { nome, versao: "v2", atual: true },
        { nome: `${ORG}/00000000000000000003-${H1}.json`, versao: "v3", apagado: true },
        { nome: `${ORG}/00000000000000000009-${H2}.json`, versao: "v4", atual: true },
        { nome: "../segredo.txt", versao: "x" },
      ]),
    ]);
    const texto = leitura.anomalias.join(" | ");
    expect(texto).toMatch(/sobrescrita/);
    expect(texto).toMatch(/apagada/);
    expect(texto).toMatch(/fora do padrão/);
    // Duas âncoras para a mesma sequência com hashes diferentes: quem verifica acusa o conflito.
    expect(leitura.ancoras.filter((a) => a.seq === "9").map((a) => a.hash).sort()).toEqual([H1, H2]);
  });
});

describe("situação da âncora na tela", () => {
  const agora = new Date("2027-01-02T12:00:00Z");
  it("classifica sem registros, em dia, pendente e atrasada", () => {
    expect(situacaoAncora({ cabecaSeq: null, ancoraSeq: null, primeiroPendenteEm: null, agora })).toBe("SEM_REGISTROS");
    expect(situacaoAncora({ cabecaSeq: 5n, ancoraSeq: 5n, primeiroPendenteEm: null, agora })).toBe("EM_DIA");
    expect(situacaoAncora({ cabecaSeq: 6n, ancoraSeq: 5n, primeiroPendenteEm: new Date(agora.getTime() - 60_000), agora })).toBe("PENDENTE");
    expect(situacaoAncora({ cabecaSeq: 6n, ancoraSeq: null, primeiroPendenteEm: new Date(agora.getTime() - LIMITE_ATRASO_ANCORA_MS - 1), agora })).toBe("ATRASADA");
    // Corte do fim ou hash diferente na sequência ancorada: divergente, nunca "em dia".
    expect(situacaoAncora({ cabecaSeq: 4n, ancoraSeq: 5n, primeiroPendenteEm: null, agora })).toBe("DIVERGENTE");
    expect(situacaoAncora({ cabecaSeq: 5n, ancoraSeq: 5n, ancoraHash: "aa", hashAtualNaSeqAncorada: "bb", primeiroPendenteEm: null, agora })).toBe("DIVERGENTE");
  });
});
