import { describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { atingeSeveridade, ErroConfigAlertas, lerConfigAlertas, type ConfigAlertas } from "./config";
import { assinar, montarCorpo } from "./montar";
import { criarClienteWebhook } from "./webhook";
import { entregarAlertas, MAX_TENTATIVAS, proximaTentativa } from "./entregar";

const SEGREDO = "s".repeat(40);
const config = (p: Partial<ConfigAlertas> = {}): ConfigAlertas => ({ url: new URL("https://alertas.exemplo.test/hook/abc?token=x"), segredo: SEGREDO, severidadeMinima: "ALTA", urlPublica: "https://governorweb.exemplo.test", ...p });

describe("configuração", () => {
  it("sem URL, alertas desligados", () => {
    expect(lerConfigAlertas({})).toBeNull();
    expect(lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "  " })).toBeNull();
  });
  it("aceita https e lê os opcionais", () => {
    const c = lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "https://x.example/h", GW_ALERTA_WEBHOOK_SEGREDO: SEGREDO, GW_ALERTA_SEVERIDADE_MINIMA: "media", GW_URL_PUBLICA: "https://painel.example/qualquer/caminho" });
    expect(c).toMatchObject({ segredo: SEGREDO, severidadeMinima: "MEDIA", urlPublica: "https://painel.example" });
  });
  it("recusa http (fora de localhost em dev), credencial na URL, fragmento, segredo curto e severidade inválida", () => {
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "http://x.example/h" })).toThrow(ErroConfigAlertas);
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "http://localhost:9000/h", NODE_ENV: "production" })).toThrow(ErroConfigAlertas);
    expect(lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "http://localhost:9000/h", NODE_ENV: "development" })?.url.host).toBe("localhost:9000");
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "https://u:p@x.example/h" })).toThrow(/usuário e senha/);
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "https://x.example/h#a" })).toThrow(/fragmento/);
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "https://x.example/h", GW_ALERTA_WEBHOOK_SEGREDO: "curto" })).toThrow(/32/);
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "https://x.example/h", GW_ALERTA_SEVERIDADE_MINIMA: "URGENTE" })).toThrow(/SEVERIDADE/);
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "javascript:alert(1)" })).toThrow(ErroConfigAlertas);
  });
  it("severidade mínima", () => {
    expect(atingeSeveridade("CRITICA", "ALTA")).toBe(true);
    expect(atingeSeveridade("MEDIA", "ALTA")).toBe(false);
  });
});

describe("corpo do alerta", () => {
  const alerta = { id: "11111111-1111-4111-8111-111111111111", organizacaoId: "org-1", origem: "DETECCAO" as const, categoria: "VIAGEM_IMPOSSIVEL", severidade: "ALTA", criadoEm: new Date("2027-01-05T10:00:00Z") };
  it("diz o que aconteceu e aponta para a tela, sem dado pessoal", () => {
    const c = JSON.parse(montarCorpo(alerta, "https://painel.example"));
    expect(c).toMatchObject({ tipo: "governorweb.alerta", versao: 1, titulo: "Viagem impossível", severidade: "ALTA", link: "https://painel.example/deteccoes?regra=VIAGEM_IMPOSSIVEL" });
    expect(c.text).toBe("[GovernorWeb] Detecção ALTA: Viagem impossível. Detalhes: https://painel.example/deteccoes?regra=VIAGEM_IMPOSSIVEL");
    expect(Object.keys(c).sort()).toEqual(["categoria", "criadoEm", "id", "link", "organizacao", "origem", "severidade", "text", "tipo", "titulo", "versao"]);
  });
  it("mudança e sem URL pública", () => {
    const c = JSON.parse(montarCorpo({ ...alerta, origem: "MUDANCA", categoria: "MFA_REMOVIDO" }, null));
    expect(c).toMatchObject({ titulo: "MFA removido", link: null });
    expect(c.text).toContain("Detalhes no painel do GovernorWeb");
  });
  it("assinatura HMAC-SHA256 de timestamp.corpo", () => {
    expect(assinar("{}", SEGREDO, 1700000000)).toBe(createHmac("sha256", SEGREDO).update("1700000000.{}").digest("hex"));
  });
});

describe("cliente do webhook", () => {
  const resposta = (status: number) => new Response(status === 204 ? null : "corpo que não deve ser lido", { status });
  it("faz POST só na URL configurada, com assinatura, sem seguir redirecionamento", async () => {
    const f = vi.fn(async () => resposta(204));
    const enviar = criarClienteWebhook(config(), f as unknown as typeof fetch);
    expect(await enviar('{"a":1}', "id-1", new Date(1_700_000_000_000))).toEqual({ ok: true, erro: null });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://alertas.exemplo.test/hook/abc?token=x");
    expect(init).toMatchObject({ method: "POST", redirect: "manual", body: '{"a":1}' });
    const h = init.headers as Record<string, string>;
    expect(h["x-governorweb-assinatura"]).toBe(`sha256=${assinar('{"a":1}', SEGREDO, 1_700_000_000)}`);
    expect(h["x-governorweb-timestamp"]).toBe("1700000000");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it("sem segredo, sem cabeçalho de assinatura", async () => {
    const f = vi.fn(async () => resposta(200));
    await criarClienteWebhook(config({ segredo: null }), f as unknown as typeof fetch)("{}", "id");
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].headers).not.toHaveProperty("x-governorweb-assinatura");
  });
  it("redirecionamento, erro HTTP e falha de rede viram erro curto, sem o conteúdo da resposta", async () => {
    expect(await criarClienteWebhook(config(), (async () => resposta(302)) as unknown as typeof fetch)("{}", "id")).toEqual({ ok: false, erro: "redirecionamento recusado (HTTP 302)" });
    expect(await criarClienteWebhook(config(), (async () => resposta(500)) as unknown as typeof fetch)("{}", "id")).toEqual({ ok: false, erro: "HTTP 500" });
    const timeout = Object.assign(new Error("x"), { name: "TimeoutError" });
    expect(await criarClienteWebhook(config(), (async () => { throw timeout; }) as unknown as typeof fetch)("{}", "id")).toEqual({ ok: false, erro: "tempo esgotado" });
    expect(await criarClienteWebhook(config(), (async () => { throw new TypeError("fetch failed: segredo"); }) as unknown as typeof fetch)("{}", "id")).toEqual({ ok: false, erro: "falha de rede (TypeError)" });
  });
});

describe("entrega", () => {
  type Linha = { id: string; origem: string; categoria: string; severidade: string; criadoEm: Date; tentativas: number; estado: string; proximaTentativaEm: Date; enviadoEm?: Date | null; ultimoErro?: string | null };
  const ORDEM = ["CRITICA", "ALTA", "MEDIA", "BAIXA"];
  /** Banco de mentira: a reivindicação imita o SQL (pendentes vencidos, mais graves primeiro, reserva). */
  function banco(linhas: Linha[]) {
    const tx = {
      $queryRaw: async () => {
        const escolhidos = linhas
          .filter((l) => l.estado === "PENDENTE" && l.proximaTentativaEm <= agora)
          .sort((x, y) => ORDEM.indexOf(x.severidade) - ORDEM.indexOf(y.severidade) || x.criadoEm.getTime() - y.criadoEm.getTime())
          .slice(0, 20);
        for (const l of escolhidos) l.proximaTentativaEm = new Date(agora.getTime() + 10 * 60_000);
        return escolhidos.map((l) => ({ id: l.id, origem: l.origem, categoria: l.categoria, severidade: l.severidade, criado_em: l.criadoEm, tentativas: l.tentativas }));
      },
      alertaSaida: {
        update: async ({ where, data }: { where: { id: string }; data: Partial<Linha> }) => Object.assign(linhas.find((l) => l.id === where.id) as Linha, data),
        updateMany: async ({ where, data }: { where: { id: { in: string[] } }; data: Partial<Linha> }) => {
          for (const l of linhas.filter((x) => where.id.in.includes(x.id) && x.estado === "PENDENTE")) Object.assign(l, data);
          return { count: 0 };
        },
      },
    };
    return <T>(fn: (t: never) => Promise<T>) => fn(tx as never);
  }
  const agora = new Date("2027-01-05T12:00:00Z");
  const linha = (id: string, tentativas = 0, severidade = "ALTA", minutosAtras = 0): Linha => ({
    id, origem: "MUDANCA", categoria: "MFA_REMOVIDO", severidade, criadoEm: new Date(agora.getTime() - minutosAtras * 60_000), tentativas, estado: "PENDENTE", proximaTentativaEm: agora,
  });

  it("marca enviado e reagenda a falha com espera crescente", async () => {
    const linhas = [linha("a", 0, "ALTA", 2), linha("b", 0, "ALTA", 1)];
    const enviar = vi.fn(async (_c: string, id: string) => (id === "a" ? { ok: true, erro: null } : { ok: false, erro: "HTTP 503" }));
    expect(await entregarAlertas(banco(linhas), "org", config(), enviar, () => agora)).toEqual({ enviados: 1, falhas: 1, interrompido: false });
    expect(linhas[0]).toMatchObject({ estado: "ENVIADO", tentativas: 1, ultimoErro: null });
    expect(linhas[1]).toMatchObject({ estado: "PENDENTE", tentativas: 1, ultimoErro: "HTTP 503" });
    expect(linhas[1]?.proximaTentativaEm.getTime()).toBe(agora.getTime() + 5 * 60_000);
  });
  it("desiste depois do máximo de tentativas", async () => {
    const linhas = [linha("c", MAX_TENTATIVAS - 1)];
    await entregarAlertas(banco(linhas), "org", config(), async () => ({ ok: false, erro: "HTTP 500" }), () => agora);
    expect(linhas[0]).toMatchObject({ estado: "FALHOU", tentativas: MAX_TENTATIVAS });
  });
  it("o mais grave sai primeiro, mesmo atrás de uma rajada mais antiga", async () => {
    const linhas = [linha("velho-1", 0, "MEDIA", 30), linha("velho-2", 0, "ALTA", 20), linha("critico", 0, "CRITICA", 1)];
    const ordem: string[] = [];
    await entregarAlertas(banco(linhas), "org", config(), async (_c, id) => (ordem.push(id), { ok: true, erro: null }), () => agora);
    expect(ordem).toEqual(["critico", "velho-2", "velho-1"]);
  });
  it("receptor que não responde: para no primeiro tempo esgotado e devolve o resto à fila", async () => {
    const linhas = [linha("x", 0, "ALTA", 3), linha("y", 0, "ALTA", 2), linha("z", 0, "ALTA", 1)];
    const enviar = vi.fn(async () => ({ ok: false, erro: "tempo esgotado" }));
    const r = await entregarAlertas(banco(linhas), "org", config(), enviar, () => agora);
    expect(r).toEqual({ enviados: 0, falhas: 1, interrompido: true });
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(linhas[1]?.proximaTentativaEm).toEqual(agora);
    expect(linhas[2]?.proximaTentativaEm).toEqual(agora);
  });
  it("orçamento de tempo esgotado: o que sobrou volta para a fila sem esperar a reserva", async () => {
    const linhas = [linha("p", 0, "ALTA", 2), linha("q", 0, "ALTA", 1)];
    const r = await entregarAlertas(banco(linhas), "org", config(), async () => ({ ok: true, erro: null }), () => agora, -1);
    expect(r.interrompido).toBe(true);
    expect(linhas.every((l) => l.estado === "PENDENTE" && l.proximaTentativaEm.getTime() === agora.getTime())).toBe(true);
  });
  it("espera de 5, 10, 20, 40 minutos, até 6 horas", () => {
    expect([1, 2, 3, 4, 20].map((t) => (proximaTentativa(t, agora).getTime() - agora.getTime()) / 60_000)).toEqual([5, 10, 20, 40, 360]);
  });
});
