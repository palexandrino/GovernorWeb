import { describe, expect, it } from "vitest";
import { HASH_INICIAL, hashDaLinha, type LinhaAuditoria } from "./cadeia";
import { ErroAncora, ErroAncoraVolume, type LeituraBlob } from "./destinos";
import type { DocumentoAncora } from "./documento";
import { limparCacheTestemunha, testemunhar, testemunharComCache } from "./testemunha";
import type { LeitorCadeia } from "./verificar";

const ORG = "11111111-2222-4333-8444-555555555555";
const OUTRA = "11111111-2222-4333-8444-555555555556";
const AGORA = new Date("2027-01-03T12:00:00Z");

/** Cadeia válida com `n` registros, o primeiro criado `idadeMin` minutos antes de AGORA. */
function cadeia(n: number, idadeMin = 600): LinhaAuditoria[] {
  const linhas: LinhaAuditoria[] = [];
  let anterior = HASH_INICIAL;
  for (let i = 1; i <= n; i++) {
    const l: LinhaAuditoria = {
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      organizacao_id: ORG,
      seq: String(i),
      criado_em: new Date(AGORA.getTime() - (idadeMin - i) * 60_000).toISOString(),
      operador_id: null,
      acao: "RETENCAO_ALTERADA",
      alvo_tipo: "ORGANIZACAO",
      alvo_id: ORG,
      detalhes: "{}",
      ip: null,
      hash_anterior: anterior,
      hash: "",
    };
    l.hash = hashDaLinha(anterior, l);
    anterior = l.hash;
    linhas.push(l);
  }
  return linhas;
}

function leitorDe(linhas: LinhaAuditoria[]): LeitorCadeia {
  return {
    tipoTabela: async () => "r",
    linhas: async (_org, depoisDe, limite) => linhas.filter((l) => BigInt(l.seq) > depoisDe).slice(0, limite),
    cabecas: async () => (linhas.length ? [{ organizacaoId: ORG, seq: BigInt(linhas.length) }] : []),
  };
}

const ancora = (l: LinhaAuditoria, org = ORG): DocumentoAncora => ({ versao: "gw-ancora-v1", organizacaoId: org, seq: l.seq, hash: l.hash, cabecaEm: l.criado_em, exportadaEm: l.criado_em });
const blob = (ancoras: DocumentoAncora[], anomalias: string[] = []) => async (_url: string, opcoes: { prefixo: string }): Promise<LeituraBlob> => {
  expect(opcoes.prefixo).toBe(`${ORG}/`);
  return { ancoras, anomalias };
};
const URL_BLOB = "https://contaancora.blob.core.windows.net/ancora-auditoria";

describe("testemunha da âncora na web", () => {
  it("sem URL do armazenamento: indisponível, sem ler nada", async () => {
    const r = await testemunhar(ORG, { leitor: leitorDe(cadeia(3)), lerAncoras: () => { throw new Error("não deveria ler"); }, agora: () => AGORA });
    expect(r.situacao).toBe("INDISPONIVEL");
  });

  it("cadeia íntegra e âncora em dia: confere", async () => {
    const l = cadeia(5);
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(l), lerAncoras: blob([ancora(l[2]!), ancora(l[4]!)]), agora: () => AGORA });
    expect(r).toMatchObject({ situacao: "CONFERE", ancoras: 2, maiorSeqAncorada: "5", registros: "5", problemas: [] });
  });

  it("âncora plantada pelo coletor com hash forjado: não confere", async () => {
    const l = cadeia(4);
    const forjada = { ...ancora(l[3]!), hash: "ab".repeat(32) };
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(l), lerAncoras: blob([ancora(l[1]!), forjada]), agora: () => AGORA });
    expect(r.situacao).toBe("NAO_CONFERE");
    expect(r.problemas.join(" ")).toMatch(/sequência 4 tem outro hash/);
  });

  it("log cortado depois da âncora: não confere", async () => {
    const l = cadeia(6);
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(l.slice(0, 4)), lerAncoras: blob([ancora(l[5]!)]), agora: () => AGORA });
    expect(r.situacao).toBe("NAO_CONFERE");
    expect(r.problemas.join(" ")).toMatch(/não existe mais/);
  });

  it("registro alterado no banco: não confere", async () => {
    const l = cadeia(3);
    const alterada = l.map((x) => (x.seq === "2" ? { ...x, detalhes: '{"dias": 1}' } : x));
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(alterada), lerAncoras: blob([ancora(l[2]!)]), agora: () => AGORA });
    expect(r.situacao).toBe("NAO_CONFERE");
    expect(r.problemas.join(" ")).toMatch(/quebra na sequência 2/);
  });

  it("coletor parou de ancorar (registros sem âncora há mais de 3 horas): não confere", async () => {
    const l = cadeia(10, 600);
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(l), lerAncoras: blob([ancora(l[1]!)]), agora: () => AGORA });
    expect(r.situacao).toBe("NAO_CONFERE");
    expect(r.problemas.join(" ")).toMatch(/sem âncora externa desde/);
  });

  it("sobrescrita ou exclusão no armazenamento aparece mesmo com a cadeia íntegra", async () => {
    const l = cadeia(2);
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(l), lerAncoras: blob([ancora(l[1]!)], [`a âncora ${ORG}/x foi sobrescrita (2 versões)`]), agora: () => AGORA });
    expect(r.situacao).toBe("NAO_CONFERE");
    expect(r.problemas).toContain(`a âncora ${ORG}/x foi sobrescrita (2 versões)`);
  });

  it("organização nova, sem âncora ainda e dentro do prazo: aguardando; fora do prazo: não confere", async () => {
    const recente = cadeia(2, 30);
    expect((await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(recente), lerAncoras: blob([]), agora: () => AGORA })).situacao).toBe("PENDENTE");
    const antiga = cadeia(2, 600);
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(antiga), lerAncoras: blob([]), agora: () => AGORA });
    expect(r.situacao).toBe("NAO_CONFERE");
  });

  it("sem registros e sem âncoras: nada a conferir", async () => {
    expect((await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe([]), lerAncoras: blob([]), agora: () => AGORA })).situacao).toBe("SEM_REGISTROS");
  });

  it("âncora de outra organização na resposta é ignorada", async () => {
    const l = cadeia(3);
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(l), lerAncoras: blob([ancora(l[2]!), { ...ancora(l[2]!, OUTRA), hash: "cd".repeat(32) }]), agora: () => AGORA });
    expect(r).toMatchObject({ situacao: "CONFERE", ancoras: 1 });
  });

  it("falha ao ler o armazenamento: 'não foi possível conferir', nunca 'adulterado'", async () => {
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(cadeia(2)), lerAncoras: async () => { throw new ErroAncora("o Blob recusou a listagem das âncoras (HTTP 403)"); }, agora: () => AGORA });
    expect(r).toMatchObject({ situacao: "FALHA_LEITURA", problemas: ["o Blob recusou a listagem das âncoras (HTTP 403)"] });
    const r2 = await testemunhar(ORG, { url: URL_BLOB, leitor: { ...leitorDe(cadeia(2)), linhas: async () => { throw new Error("conexão caiu: senha=xyz"); } }, lerAncoras: blob([]), agora: () => AGORA });
    expect(r2.situacao).toBe("FALHA_LEITURA");
    expect(r2.problemas.join(" ")).not.toMatch(/senha/);
  });

  it("prazo total: devolve 'não foi possível conferir' e o trabalho para no próximo lote", async () => {
    const l = cadeia(3);
    let lotes = 0;
    const lento: LeitorCadeia = {
      ...leitorDe(l),
      linhas: async (org, depoisDe) => {
        lotes++;
        await new Promise((r) => setTimeout(r, 80));
        return leitorDe(l).linhas(org, depoisDe, 1);
      },
    };
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: lento, lerAncoras: blob([ancora(l[2]!)]), agora: () => AGORA, prazoMs: 50 });
    expect(r.situacao).toBe("FALHA_LEITURA");
    expect(r.problemas.join(" ")).toMatch(/tempo limite/);
    const depois = lotes;
    await new Promise((res) => setTimeout(res, 300));
    expect(lotes).toBe(depois); // cancelado: não continuou lendo a trilha
  });

  it("trilha acima do teto: fica para o comando de verificação, sem acusar adulteração", async () => {
    const l = cadeia(30);
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(l), lerAncoras: blob([ancora(l[29]!)]), agora: () => AGORA, maxRegistros: 10 });
    expect(r.situacao).toBe("FALHA_LEITURA");
    expect(r.problemas.join(" ")).toMatch(/auditoria:verificar/);
  });

  it("volume anormal de blobs no armazenamento: não confere", async () => {
    const r = await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe(cadeia(2)), lerAncoras: async () => { throw new ErroAncoraVolume("volume anormal no armazenamento da âncora (mais de 50000 blobs e versões)"); }, agora: () => AGORA });
    expect(r).toMatchObject({ situacao: "NAO_CONFERE", problemas: [expect.stringMatching(/volume anormal/)] });
  });

  it("passa o teto de blobs e o cancelamento para a leitura do Blob", async () => {
    let opcoesVistas: { maxBlobs?: number; cancelado?: () => boolean } = {};
    await testemunhar(ORG, { url: URL_BLOB, leitor: leitorDe([]), lerAncoras: async (_u, o) => { opcoesVistas = o; return { ancoras: [], anomalias: [] }; }, agora: () => AGORA });
    expect(opcoesVistas.maxBlobs).toBeGreaterThan(0);
    expect(opcoesVistas.cancelado?.()).toBe(true); // depois de terminar, qualquer leitura atrasada para
  });

  it("aberturas simultâneas da tela esperam a mesma conferência", async () => {
    limparCacheTestemunha();
    const l = cadeia(2);
    let leituras = 0;
    const lerAncoras = async (): Promise<LeituraBlob> => { leituras++; await new Promise((r) => setTimeout(r, 30)); return { ancoras: [ancora(l[1]!)], anomalias: [] }; };
    const deps = { url: URL_BLOB, leitor: leitorDe(l), lerAncoras, agora: () => AGORA };
    const [a, b, c] = await Promise.all([testemunharComCache(ORG, deps), testemunharComCache(ORG, deps), testemunharComCache(ORG, deps)]);
    expect(leituras).toBe(1);
    expect([a.situacao, b.situacao, c.situacao]).toEqual(["CONFERE", "CONFERE", "CONFERE"]);
    limparCacheTestemunha();
  });

  it("cache por organização: não relê dentro do prazo", async () => {
    limparCacheTestemunha();
    const l = cadeia(2);
    let leituras = 0;
    const lerAncoras = async (): Promise<LeituraBlob> => { leituras++; return { ancoras: [ancora(l[1]!)], anomalias: [] }; };
    await testemunharComCache(ORG, { url: URL_BLOB, leitor: leitorDe(l), lerAncoras, agora: () => AGORA });
    await testemunharComCache(ORG, { url: URL_BLOB, leitor: leitorDe(l), lerAncoras, agora: () => AGORA });
    expect(leituras).toBe(1);
    limparCacheTestemunha();
  });
});
