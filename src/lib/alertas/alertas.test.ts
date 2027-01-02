import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:tls";
import { createServer as criarServidorTcp } from "node:net";
import { atingeSeveridade, descreverCanais, ErroConfigAlertas, lerConfigAlertas, type CanalEmail, type CanalJira, type CanalSentinel, type CanalServiceNow, type CanalSyslog, type CanalWebhook } from "./config";
import { assinar, montarCorpo, textoDoAlerta, type AlertaParaEnvio } from "./montar";
import { criarClienteWebhook } from "./webhook";
import { criarClienteSaida } from "./http-saida";
import { criarClienteEmail } from "./email";
import { criarClienteSentinel, registroSentinel } from "./sentinel";
import { criarClienteSyslog, mensagemCef, quadroSyslog } from "./syslog";
import { corpoJira, corpoServiceNow, criarClienteJira, criarClienteServiceNow } from "./tickets";
import { criarEnviadores } from "./canais";
import { criarRodada, entregarAlertas, MAX_TENTATIVAS, proximaTentativa } from "./entregar";

const SEGREDO = "s".repeat(40);
const ID = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const alerta: AlertaParaEnvio = { id: ID, organizacaoId: ORG, origem: "DETECCAO", categoria: "VIAGEM_IMPOSSIVEL", severidade: "ALTA", criadoEm: new Date("2027-01-05T10:00:00Z") };
const PUBLICA = "https://painel.example";
const webhook = (p: Partial<CanalWebhook> = {}): CanalWebhook => ({ canal: "WEBHOOK", url: new URL("https://alertas.exemplo.test/hook/abc?token=x"), segredo: SEGREDO, severidadeMinima: "ALTA", ...p });
type Chamada = [string, RequestInit];
const chamadas = (f: ReturnType<typeof vi.fn>) => f.mock.calls as unknown as Chamada[];
const json = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });

describe("configuração", () => {
  it("sem nenhum canal, alertas desligados", () => {
    expect(lerConfigAlertas({})).toBeNull();
    expect(lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "  ", GW_ALERTA_SEVERIDADE_MINIMA: "BAIXA" })).toBeNull();
  });
  it("webhook: aceita https e lê os opcionais", () => {
    const c = lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "https://x.example/h", GW_ALERTA_WEBHOOK_SEGREDO: SEGREDO, GW_ALERTA_SEVERIDADE_MINIMA: "media", GW_URL_PUBLICA: "https://painel.example/qualquer/caminho" });
    expect(c).toMatchObject({ severidadeMinima: "MEDIA", urlPublica: "https://painel.example", canais: [{ canal: "WEBHOOK", segredo: SEGREDO, severidadeMinima: "MEDIA" }] });
  });
  it("webhook: recusa http (fora de localhost em dev), credencial na URL, fragmento, segredo curto e severidade inválida", () => {
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "http://x.example/h" })).toThrow(ErroConfigAlertas);
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "http://localhost:9000/h", NODE_ENV: "production" })).toThrow(ErroConfigAlertas);
    expect((lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "http://localhost:9000/h", NODE_ENV: "development" })?.canais[0] as CanalWebhook).url.host).toBe("localhost:9000");
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "https://u:p@x.example/h" })).toThrow(/usuário e senha/);
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "https://x.example/h#a" })).toThrow(/fragmento/);
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "https://x.example/h", GW_ALERTA_WEBHOOK_SEGREDO: "curto" })).toThrow(/32/);
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "https://x.example/h", GW_ALERTA_SEVERIDADE_MINIMA: "URGENTE" })).toThrow(/SEVERIDADE/);
    expect(() => lerConfigAlertas({ GW_ALERTA_WEBHOOK_URL: "javascript:alert(1)" })).toThrow(ErroConfigAlertas);
  });
  it("e-mail: TLS obrigatório, autenticação em par, remetente e até 20 destinatários válidos", () => {
    const base = { GW_ALERTA_EMAIL_SMTP_HOST: "smtp.office365.com", GW_ALERTA_EMAIL_DE: "governorweb@empresa.test", GW_ALERTA_EMAIL_PARA: "soc@empresa.test; SOC@empresa.test, ti@empresa.test" };
    expect(lerConfigAlertas({ ...base, GW_ALERTA_EMAIL_SMTP_USUARIO: "u", GW_ALERTA_EMAIL_SMTP_SENHA: "p", GW_ALERTA_EMAIL_SEVERIDADE_MINIMA: "critica" })?.canais[0]).toMatchObject({ canal: "EMAIL", porta: 587, semTls: false, para: ["soc@empresa.test", "ti@empresa.test"], severidadeMinima: "CRITICA" });
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_EMAIL_SMTP_USUARIO: "u" })).toThrow(/vão juntos/);
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_EMAIL_SMTP_SEM_TLS: "1" })).toThrow(/servidor local/);
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_EMAIL_SMTP_HOST: "localhost", GW_ALERTA_EMAIL_SMTP_SEM_TLS: "1", GW_ALERTA_EMAIL_SMTP_USUARIO: "u", GW_ALERTA_EMAIL_SMTP_SENHA: "p" })).toThrow(/sem TLS/);
    expect(lerConfigAlertas({ ...base, GW_ALERTA_EMAIL_SMTP_HOST: "localhost", GW_ALERTA_EMAIL_SMTP_PORTA: "1025", GW_ALERTA_EMAIL_SMTP_SEM_TLS: "1" })?.canais[0]).toMatchObject({ semTls: true, porta: 1025 });
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_EMAIL_PARA: "soc@empresa.test\r\nBcc: x@y.test" })).toThrow(/e-mail inválido/);
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_EMAIL_DE: "Fulano <x@y.test>" })).toThrow(/e-mail inválido/);
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_EMAIL_PARA: Array.from({ length: 21 }, (_, i) => `a${i}@e.test`).join(",") })).toThrow(/20/);
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_EMAIL_SMTP_HOST: "smtp.example:25" })).toThrow(/host/);
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_EMAIL_SMTP_PORTA: "99999" })).toThrow(/porta/);
    expect(() => lerConfigAlertas({ GW_ALERTA_EMAIL_SMTP_HOST: "smtp.example" })).toThrow(/GW_ALERTA_EMAIL_DE/);
  });
  it("Sentinel: só endpoint de ingestão do Azure Monitor, id imutável da DCR e stream Custom-", () => {
    const base = { GW_ALERTA_SENTINEL_ENDPOINT: "https://gw-dce-a1b2.brazilsouth-1.ingest.monitor.azure.com", GW_ALERTA_SENTINEL_DCR_ID: `dcr-${"a".repeat(32)}`, GW_AZURE_CLIENT_ID: "33333333-3333-4333-8333-333333333333" };
    expect(lerConfigAlertas(base)?.canais[0]).toMatchObject({ canal: "SENTINEL", stream: "Custom-GovernorWebAlertas_CL", clientId: "33333333-3333-4333-8333-333333333333" });
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_SENTINEL_ENDPOINT: "https://atacante.example" })).toThrow(/ingest\.monitor/);
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_SENTINEL_ENDPOINT: "https://x.ingest.monitor.azure.com.atacante.example" })).toThrow(/ingest\.monitor/);
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_SENTINEL_ENDPOINT: "http://gw.brazilsouth-1.ingest.monitor.azure.com" })).toThrow(/https/);
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_SENTINEL_ENDPOINT: `${base.GW_ALERTA_SENTINEL_ENDPOINT}/dataCollectionRules` })).toThrow(/endereço base/);
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_SENTINEL_DCR_ID: "minha-dcr" })).toThrow(/DCR/);
    expect(() => lerConfigAlertas({ ...base, GW_ALERTA_SENTINEL_STREAM: "Microsoft-SecurityEvent" })).toThrow(/Custom-/);
    expect(() => lerConfigAlertas({ ...base, GW_AZURE_CLIENT_ID: "nao-e-guid" })).toThrow(/GUID/);
  });
  it("syslog: host, porta 6514 padrão, CA em PEM e nome do certificado", () => {
    expect(lerConfigAlertas({ GW_ALERTA_SYSLOG_HOST: "siem.empresa.test" })?.canais[0]).toMatchObject({ canal: "SYSLOG", porta: 6514, caPem: null, nomeServidor: null });
    expect(lerConfigAlertas({ GW_ALERTA_SYSLOG_HOST: "10.0.0.5", GW_ALERTA_SYSLOG_NOME_SERVIDOR: "siem.empresa.test", GW_ALERTA_SYSLOG_CA_PEM: "-----BEGIN CERTIFICATE-----\\nAAAA\\n-----END CERTIFICATE-----" })?.canais[0]).toMatchObject({ host: "10.0.0.5", nomeServidor: "siem.empresa.test", caPem: "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----" });
    expect(() => lerConfigAlertas({ GW_ALERTA_SYSLOG_HOST: "tcp://siem:514" })).toThrow(/host/);
    expect(() => lerConfigAlertas({ GW_ALERTA_SYSLOG_HOST: "siem.test", GW_ALERTA_SYSLOG_CA_PEM: "qualquer coisa" })).toThrow(/PEM/);
    expect(() => lerConfigAlertas({ GW_ALERTA_SYSLOG_HOST: "siem.test", GW_ALERTA_SYSLOG_NOME_SERVIDOR: "10.0.0.5" })).toThrow(/não um IP/);
  });
  it("Jira e ServiceNow: só o endereço base, credenciais obrigatórias, projeto e grupo validados", () => {
    const jira = { GW_ALERTA_JIRA_URL: "https://empresa.atlassian.net", GW_ALERTA_JIRA_EMAIL: "bot@empresa.test", GW_ALERTA_JIRA_TOKEN: "t".repeat(24), GW_ALERTA_JIRA_PROJETO: "SEG" };
    expect(lerConfigAlertas(jira)?.canais[0]).toMatchObject({ canal: "JIRA", projeto: "SEG", tipo: "Task" });
    expect(() => lerConfigAlertas({ ...jira, GW_ALERTA_JIRA_URL: "https://empresa.atlassian.net/rest/api/3" })).toThrow(/endereço base/);
    expect(() => lerConfigAlertas({ ...jira, GW_ALERTA_JIRA_PROJETO: 'SEG" OR project = "RH' })).toThrow(/chave do projeto/);
    expect(() => lerConfigAlertas({ ...jira, GW_ALERTA_JIRA_TOKEN: undefined })).toThrow(/GW_ALERTA_JIRA_TOKEN/);
    expect(() => lerConfigAlertas({ ...jira, GW_ALERTA_JIRA_TIPO: "Task\"}" })).toThrow(/TIPO/);
    const snow = { GW_ALERTA_SERVICENOW_URL: "https://empresa.service-now.com", GW_ALERTA_SERVICENOW_USUARIO: "gw.integracao", GW_ALERTA_SERVICENOW_SENHA: "x".repeat(20), GW_ALERTA_SERVICENOW_GRUPO: "Segurança da Informação" };
    expect(lerConfigAlertas(snow)?.canais[0]).toMatchObject({ canal: "SERVICENOW", grupo: "Segurança da Informação" });
    expect(() => lerConfigAlertas({ ...snow, GW_ALERTA_SERVICENOW_USUARIO: "a:b" })).toThrow(/USUARIO/);
    expect(() => lerConfigAlertas({ ...snow, GW_ALERTA_SERVICENOW_GRUPO: "x^ORDERBY" })).toThrow(/GRUPO/);
  });
  it("vários canais juntos; o log de partida mostra só canal, host e severidade", () => {
    const c = lerConfigAlertas({
      GW_ALERTA_WEBHOOK_URL: "https://hooks.exemplo.test/caminho/com/token-secreto",
      GW_ALERTA_JIRA_URL: "https://empresa.atlassian.net",
      GW_ALERTA_JIRA_EMAIL: "bot@empresa.test",
      GW_ALERTA_JIRA_TOKEN: "token-muito-secreto-123",
      GW_ALERTA_JIRA_PROJETO: "SEG",
      GW_ALERTA_JIRA_SEVERIDADE_MINIMA: "CRITICA",
      GW_ALERTA_SYSLOG_HOST: "siem.empresa.test",
    });
    expect(c?.canais.map((x) => x.canal)).toEqual(["WEBHOOK", "SYSLOG", "JIRA"]);
    const d = descreverCanais(c!);
    expect(d).toEqual([
      { canal: "WEBHOOK", destino: "hooks.exemplo.test", severidadeMinima: "ALTA" },
      { canal: "SYSLOG", destino: "siem.empresa.test:6514", severidadeMinima: "ALTA" },
      { canal: "JIRA", destino: "empresa.atlassian.net", severidadeMinima: "CRITICA" },
    ]);
    expect(JSON.stringify(d)).not.toMatch(/secreto|bot@/);
    expect([...criarEnviadores(c!).keys()]).toEqual(["WEBHOOK", "SYSLOG", "JIRA"]);
  });
  it("severidade mínima", () => {
    expect(atingeSeveridade("CRITICA", "ALTA")).toBe(true);
    expect(atingeSeveridade("MEDIA", "ALTA")).toBe(false);
  });
});

describe("corpo do alerta", () => {
  it("diz o que aconteceu e aponta para a tela, sem dado pessoal", () => {
    const c = JSON.parse(montarCorpo(alerta, PUBLICA));
    expect(c).toMatchObject({ tipo: "governorweb.alerta", versao: 1, titulo: "Viagem impossível", severidade: "ALTA", link: "https://painel.example/deteccoes?regra=VIAGEM_IMPOSSIVEL" });
    expect(c.text).toBe("[GovernorWeb] Detecção ALTA: Viagem impossível. Detalhes: https://painel.example/deteccoes?regra=VIAGEM_IMPOSSIVEL");
    expect(Object.keys(c).sort()).toEqual(["categoria", "criadoEm", "id", "link", "organizacao", "origem", "severidade", "text", "tipo", "titulo", "versao"]);
  });
  it("mudança e sem URL pública", () => {
    const c = JSON.parse(montarCorpo({ ...alerta, origem: "MUDANCA", categoria: "MFA_REMOVIDO" }, null));
    expect(c).toMatchObject({ titulo: "MFA removido", link: null });
    expect(c.text).toContain("Detalhes no painel do GovernorWeb");
  });
  it("texto do e-mail e dos chamados: título, quando, id e link", () => {
    const t = textoDoAlerta(alerta, PUBLICA);
    expect(t).toContain("Detecção de severidade ALTA: Viagem impossível.");
    expect(t).toContain(`Id do alerta: ${ID}`);
    expect(t).toContain("Detalhes (com login e MFA): https://painel.example/deteccoes?regra=VIAGEM_IMPOSSIVEL");
  });
  it("assinatura HMAC-SHA256 de timestamp.corpo", () => {
    expect(assinar("{}", SEGREDO, 1700000000)).toBe(createHmac("sha256", SEGREDO).update("1700000000.{}").digest("hex"));
  });
});

describe("cliente HTTP das saídas", () => {
  it("recusa destino fora da origem configurada, sem chamar a rede", async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    const r = await criarClienteSaida(new URL("https://a.example"), f as unknown as typeof fetch)(new URL("https://b.example/x"), { metodo: "POST", cabecalhos: {} });
    expect(r).toMatchObject({ ok: false, erro: "destino fora da origem configurada" });
    expect(f).not.toHaveBeenCalled();
  });
  it("só lê a resposta quando pedido, com teto de tamanho", async () => {
    const requisitar = criarClienteSaida(new URL("https://a.example"), (async () => json(200, { a: 1 })) as unknown as typeof fetch);
    expect((await requisitar(new URL("https://a.example/x"), { metodo: "GET", cabecalhos: {}, lerJson: true })).json).toEqual({ a: 1 });
    expect((await requisitar(new URL("https://a.example/x"), { metodo: "GET", cabecalhos: {} })).json).toBeUndefined();
    const grande = criarClienteSaida(new URL("https://a.example"), (async () => json(200, { a: "x".repeat(70_000) })) as unknown as typeof fetch);
    expect((await grande(new URL("https://a.example/x"), { metodo: "GET", cabecalhos: {}, lerJson: true })).json).toBeUndefined();
  });
});

describe("webhook", () => {
  const resposta = (status: number) => new Response(status === 204 ? null : "corpo que não deve ser lido", { status });
  it("faz POST só na URL configurada, com assinatura, sem seguir redirecionamento", async () => {
    const f = vi.fn(async () => resposta(204));
    const enviar = criarClienteWebhook(webhook(), PUBLICA, f as unknown as typeof fetch);
    expect(await enviar(alerta, new Date(1_700_000_000_000))).toEqual({ ok: true, erro: null });
    const [url, init] = chamadas(f)[0]!;
    expect(url).toBe("https://alertas.exemplo.test/hook/abc?token=x");
    const corpo = montarCorpo(alerta, PUBLICA);
    expect(init).toMatchObject({ method: "POST", redirect: "manual", body: corpo });
    const h = init.headers as Record<string, string>;
    expect(h["x-governorweb-assinatura"]).toBe(`sha256=${assinar(corpo, SEGREDO, 1_700_000_000)}`);
    expect(h["x-governorweb-timestamp"]).toBe("1700000000");
    expect(h["x-governorweb-id"]).toBe(ID);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it("sem segredo, sem cabeçalho de assinatura", async () => {
    const f = vi.fn(async () => resposta(200));
    await criarClienteWebhook(webhook({ segredo: null }), null, f as unknown as typeof fetch)(alerta);
    expect(chamadas(f)[0]![1].headers).not.toHaveProperty("x-governorweb-assinatura");
  });
  it("redirecionamento, erro HTTP e falha de rede viram erro curto, sem o conteúdo da resposta", async () => {
    const com = (f: () => Promise<Response>) => criarClienteWebhook(webhook(), null, f as unknown as typeof fetch)(alerta);
    expect(await com(async () => resposta(302))).toMatchObject({ ok: false, erro: "redirecionamento recusado (HTTP 302)" });
    expect(await com(async () => resposta(500))).toMatchObject({ ok: false, erro: "HTTP 500" });
    const timeout = Object.assign(new Error("x"), { name: "TimeoutError" });
    expect(await com(async () => { throw timeout; })).toEqual({ ok: false, erro: "tempo esgotado", tempoEsgotado: true });
    expect(await com(async () => { throw new TypeError("fetch failed: segredo"); })).toMatchObject({ ok: false, erro: "falha de rede (TypeError)" });
  });
});

describe("e-mail", () => {
  const canal: CanalEmail = { canal: "EMAIL", host: "smtp.empresa.test", porta: 587, semTls: false, usuario: "u", senha: "p", de: "gw@empresa.test", para: ["soc@empresa.test"], severidadeMinima: "ALTA" };
  it("assunto e texto puro, com o id no cabeçalho, sem HTML nem anexo", async () => {
    const sendMail = vi.fn(async () => ({}));
    expect(await criarClienteEmail(canal, PUBLICA, { sendMail })(alerta)).toEqual({ ok: true, erro: null });
    expect(sendMail).toHaveBeenCalledWith({ from: "gw@empresa.test", to: ["soc@empresa.test"], subject: "[GovernorWeb] Detecção ALTA: Viagem impossível", text: textoDoAlerta(alerta, PUBLICA), headers: { "X-GovernorWeb-Id": ID } });
  });
  it("limite total do envio: servidor pendurado vira tempo esgotado e a conexão é fechada", async () => {
    const close = vi.fn();
    const r = await criarClienteEmail(canal, null, { sendMail: () => new Promise(() => undefined), close }, 30)(alerta);
    expect(r).toEqual({ ok: false, erro: "tempo esgotado", tempoEsgotado: true });
    expect(close).toHaveBeenCalled();
  });
  it("falha vira código curto, sem a resposta do servidor", async () => {
    const com = (e: unknown) => criarClienteEmail(canal, null, { sendMail: async () => { throw e; } })(alerta);
    expect(await com(Object.assign(new Error("550 5.7.1 fulano@x recusado"), { code: "EENVELOPE", responseCode: 550 }))).toEqual({ ok: false, erro: "SMTP 550" });
    expect(await com(Object.assign(new Error("x"), { code: "ETIMEDOUT" }))).toEqual({ ok: false, erro: "tempo esgotado", tempoEsgotado: true });
    expect(await com(Object.assign(new Error("x"), { code: "EAUTH" }))).toEqual({ ok: false, erro: "falha SMTP (EAUTH)" });
    expect(await com(new Error("qualquer"))).toEqual({ ok: false, erro: "falha SMTP (erro)" });
  });
});

describe("Sentinel", () => {
  const canal: CanalSentinel = { canal: "SENTINEL", endpoint: new URL("https://gw-dce.brazilsouth-1.ingest.monitor.azure.com"), dcrId: `dcr-${"b".repeat(32)}`, stream: "Custom-GovernorWebAlertas_CL", clientId: "cid", severidadeMinima: "ALTA" };
  it("POST na DCR com token da identidade gerenciada, guardado entre envios", async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    const obterToken = vi.fn(async () => ({ token: "tok", expiraEm: null }));
    const enviar = criarClienteSentinel(canal, PUBLICA, { fetchImpl: f as unknown as typeof fetch, obterToken });
    const agora = new Date("2027-01-05T10:01:00Z");
    expect(await enviar(alerta, agora)).toEqual({ ok: true, erro: null });
    await enviar(alerta, agora);
    expect(obterToken).toHaveBeenCalledTimes(1);
    expect(obterToken).toHaveBeenCalledWith("https://monitor.azure.com", "cid");
    const [url, init] = chamadas(f)[0]!;
    expect(url).toBe(`https://gw-dce.brazilsouth-1.ingest.monitor.azure.com/dataCollectionRules/dcr-${"b".repeat(32)}/streams/Custom-GovernorWebAlertas_CL?api-version=2023-01-01`);
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(JSON.parse(init.body as string)).toEqual([registroSentinel(alerta, PUBLICA, agora)]);
    expect(Object.keys(registroSentinel(alerta, PUBLICA, agora)).sort()).toEqual(["AlertaId", "Categoria", "CriadoEm", "Link", "OrganizacaoId", "Origem", "Severidade", "TimeGenerated", "Titulo"]);
  });
  it("respeita o vencimento informado pela plataforma", async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    const obterToken = vi.fn(async () => ({ token: "tok", expiraEm: Date.now() + 60_000 }));
    const enviar = criarClienteSentinel(canal, null, { fetchImpl: f as unknown as typeof fetch, obterToken });
    await enviar(alerta);
    await enviar(alerta);
    // Vence em 1 min (menos que a margem de 5 min): não é reaproveitado.
    expect(obterToken).toHaveBeenCalledTimes(2);
  });
  it("401 descarta o token; sem token, falha sem chamar a rede", async () => {
    const f = vi.fn(async () => new Response(null, { status: 401 }));
    const obterToken = vi.fn(async () => ({ token: "tok", expiraEm: null }));
    const enviar = criarClienteSentinel(canal, null, { fetchImpl: f as unknown as typeof fetch, obterToken });
    expect(await enviar(alerta)).toMatchObject({ ok: false, erro: "HTTP 401" });
    await enviar(alerta);
    expect(obterToken).toHaveBeenCalledTimes(2);
    const semToken = vi.fn(async () => new Response(null, { status: 204 }));
    expect(await criarClienteSentinel(canal, null, { fetchImpl: semToken as unknown as typeof fetch, obterToken: async () => { throw new Error("x"); } })(alerta)).toEqual({ ok: false, erro: "sem token da identidade gerenciada" });
    expect(semToken).not.toHaveBeenCalled();
  });
});

describe("syslog e CEF", () => {
  it("CEF com escape de cabeçalho e de extensão", () => {
    const m = mensagemCef({ ...alerta, categoria: "VIAGEM_IMPOSSIVEL" }, "https://painel.example/x?a=b|c", "0.3.0");
    expect(m.startsWith("CEF:0|P.Alexandrino|GovernorWeb|0.3.0|DETECCAO:VIAGEM_IMPOSSIVEL|Viagem impossível|8|")).toBe(true);
    expect(m).toContain(`externalId=${ID}`);
    expect(m).toContain("request=https://painel.example/x?a\\=b|c/deteccoes?regra\\=VIAGEM_IMPOSSIVEL");
    expect(m).not.toMatch(/[\r\n]/);
  });
  it("quadro RFC 5425: contagem de octetos exata, facility authpriv e severidade", () => {
    const q = quadroSyslog({ ...alerta, severidade: "CRITICA" }, null, "", new Date("2027-01-05T10:00:00Z"));
    const [n, ...resto] = q.split(" ");
    expect(Buffer.byteLength(resto.join(" "), "utf8")).toBe(Number(n));
    expect(resto.join(" ").startsWith("<82>1 2027-01-05T10:00:00.000Z governorweb GovernorWeb - alerta - CEF:0|")).toBe(true);
  });

  // Receptor TLS de verdade, com CA própria: o cliente confere o certificado.
  let dir = "";
  let servidor: Server | null = null;
  let porta = 0;
  let caPem = "";
  const recebido: string[] = [];
  const temOpenssl = (() => {
    try {
      execFileSync("openssl", ["version"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();
  beforeAll(async () => {
    if (!temOpenssl) return;
    dir = mkdtempSync(join(tmpdir(), "gw-syslog-"));
    const o = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "ignore" });
    o("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "1", "-subj", "/CN=CA de teste");
    o("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "srv.key", "-out", "srv.csr", "-subj", "/CN=siem.teste");
    execFileSync("sh", ["-c", "printf 'subjectAltName=DNS:siem.teste,IP:127.0.0.1' > ext.cnf"], { cwd: dir });
    o("x509", "-req", "-in", "srv.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "srv.pem", "-days", "1", "-extfile", "ext.cnf");
    const ler = (nome: string) => readFileSync(join(dir, nome)); // eslint-disable-line security/detect-non-literal-fs-filename -- arquivos que o próprio teste gerou num diretório temporário
    caPem = ler("ca.pem").toString("utf8");
    servidor = createServer({ key: ler("srv.key"), cert: ler("srv.pem") }, (s) => {
      let dados = "";
      s.on("data", (d) => (dados += d.toString("utf8")));
      s.on("end", () => recebido.push(dados));
    });
    await new Promise<void>((r) => servidor!.listen(0, "127.0.0.1", () => r()));
    porta = (servidor.address() as { port: number }).port;
  });
  afterAll(() => {
    servidor?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const canal = (p: Partial<CanalSyslog> = {}): CanalSyslog => ({ canal: "SYSLOG", host: "127.0.0.1", porta, caPem, nomeServidor: "siem.teste", severidadeMinima: "ALTA", ...p });

  it.skipIf(!temOpenssl)("entrega por TLS conferindo o certificado pela CA informada", async () => {
    expect(await criarClienteSyslog(canal(), PUBLICA, "0.3.0")(alerta)).toEqual({ ok: true, erro: null });
    await new Promise((r) => setTimeout(r, 50));
    expect(recebido.at(-1)).toMatch(/^\d+ <83>1 .+ CEF:0\|P\.Alexandrino\|GovernorWeb\|0\.3\.0\|/);
  });
  it.skipIf(!temOpenssl)("recusa receptor com certificado que não confere (CA pública ou nome errado)", async () => {
    const semCa = await criarClienteSyslog(canal({ caPem: null }), null, "")(alerta);
    expect(semCa.ok).toBe(false);
    expect(semCa.erro).toMatch(/^falha TLS ou de rede/);
    const nomeErrado = await criarClienteSyslog(canal({ nomeServidor: "outro.teste" }), null, "")(alerta);
    expect(nomeErrado).toMatchObject({ ok: false });
  });
  it.skipIf(!temOpenssl)("receptor que exige certificado de cliente (recusa depois do handshake no TLS 1.3) não conta como entregue", async () => {
    const exigente = createServer({ key: readFileSync(join(dir, "srv.key")), cert: readFileSync(join(dir, "srv.pem")), requestCert: true, rejectUnauthorized: true }, (s) => s.resume()); // eslint-disable-line security/detect-non-literal-fs-filename -- arquivos do próprio teste
    exigente.on("tlsClientError", () => undefined);
    await new Promise<void>((r) => exigente.listen(0, "127.0.0.1", () => r()));
    try {
      const r = await criarClienteSyslog(canal({ porta: (exigente.address() as { port: number }).port }), null, "")(alerta);
      expect(r.ok).toBe(false);
    } finally {
      exigente.close();
    }
  });
  it("limite absoluto: receptor que aceita a conexão e nunca completa o TLS vira tempo esgotado", async () => {
    const mudo = criarServidorTcp((s) => s.on("error", () => undefined));
    await new Promise<void>((r) => mudo.listen(0, "127.0.0.1", () => r()));
    try {
      const canalMudo: CanalSyslog = { canal: "SYSLOG", host: "127.0.0.1", porta: (mudo.address() as { port: number }).port, caPem: null, nomeServidor: null, severidadeMinima: "ALTA" };
      expect(await criarClienteSyslog(canalMudo, null, "", undefined, 200)(alerta)).toEqual({ ok: false, erro: "tempo esgotado", tempoEsgotado: true });
    } finally {
      mudo.close();
    }
  });
  it("porta fechada vira erro curto", async () => {
    const r = await criarClienteSyslog({ canal: "SYSLOG", host: "127.0.0.1", porta: 1, caPem: null, nomeServidor: null, severidadeMinima: "ALTA" }, null, "")(alerta);
    expect(r).toEqual({ ok: false, erro: "falha TLS ou de rede (ECONNREFUSED)" });
  });
});

describe("chamados", () => {
  const jira: CanalJira = { canal: "JIRA", url: new URL("https://empresa.atlassian.net"), email: "bot@empresa.test", token: "t".repeat(24), projeto: "SEG", tipo: "Task", severidadeMinima: "ALTA" };
  const snow: CanalServiceNow = { canal: "SERVICENOW", url: new URL("https://empresa.service-now.com"), usuario: "gw", senha: "s".repeat(20), grupo: "Segurança", severidadeMinima: "ALTA" };

  it("Jira: procura pelo rótulo do alerta e só abre se não houver; sem dado pessoal", async () => {
    const f = vi.fn(async (url: string) => (url.includes("/search/jql") ? json(200, { issues: [] }) : json(201, { key: "SEG-1" })));
    expect(await criarClienteJira(jira, PUBLICA, f as unknown as typeof fetch)(alerta)).toEqual({ ok: true, erro: null });
    const [busca, criar] = chamadas(f);
    expect(new URL(busca![0]).searchParams.get("jql")).toBe(`project = "SEG" AND labels = "gw-alerta-${ID}"`);
    expect(busca![1].method).toBe("GET");
    expect((busca![1].headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from(`bot@empresa.test:${"t".repeat(24)}`).toString("base64")}`);
    expect(criar![0]).toBe("https://empresa.atlassian.net/rest/api/3/issue");
    expect(JSON.parse(criar![1].body as string)).toEqual(corpoJira(jira, alerta, PUBLICA));
    expect(corpoJira(jira, alerta, PUBLICA).fields.labels).toEqual(["governorweb", `gw-alerta-${ID}`, "severidade-alta"]);
  });
  it("Jira: chamado já aberto (nova tentativa depois de queda) não duplica; consulta que falha não abre", async () => {
    const achou = vi.fn(async () => json(200, { issues: [{ key: "SEG-1" }] }));
    expect(await criarClienteJira(jira, null, achou as unknown as typeof fetch)(alerta)).toEqual({ ok: true, erro: null });
    expect(achou).toHaveBeenCalledTimes(1);
    const falha = vi.fn(async () => json(401, {}));
    expect(await criarClienteJira(jira, null, falha as unknown as typeof fetch)(alerta)).toMatchObject({ ok: false, erro: "consulta do chamado: HTTP 401" });
    const lento = vi.fn(async () => { throw Object.assign(new Error("x"), { name: "TimeoutError" }); });
    expect(await criarClienteJira(jira, null, lento as unknown as typeof fetch)(alerta)).toEqual({ ok: false, erro: "consulta do chamado: tempo esgotado", tempoEsgotado: true });
    expect(falha).toHaveBeenCalledTimes(1);
    const estranha = vi.fn(async () => json(200, { outra: 1 }));
    expect(await criarClienteJira(jira, null, estranha as unknown as typeof fetch)(alerta)).toEqual({ ok: false, erro: "consulta do chamado: resposta inesperada" });
    expect(await criarClienteJira(jira, null, achou as unknown as typeof fetch)({ ...alerta, id: `${ID}" OR labels != "x` })).toEqual({ ok: false, erro: "id de alerta inválido" });
  });
  it("ServiceNow: procura pelo correlation_id e abre com urgência e impacto pela severidade", async () => {
    const GRUPO = "c".repeat(32);
    const f = vi.fn(async (url: string, init: RequestInit) => (url.includes("sys_user_group") ? json(200, { result: [{ sys_id: GRUPO }] }) : init.method === "GET" ? json(200, { result: [] }) : json(201, { result: { sys_id: "x" } })));
    const enviar = criarClienteServiceNow(snow, PUBLICA, f as unknown as typeof fetch);
    expect(await enviar({ ...alerta, severidade: "CRITICA" })).toEqual({ ok: true, erro: null });
    const [grupo, busca, criar] = chamadas(f);
    expect(new URL(grupo![0]).searchParams.get("sysparm_query")).toBe("name=Segurança");
    expect(new URL(busca![0]).searchParams.get("sysparm_query")).toBe(`correlation_id=${ID}`);
    // Sem valor de exibição: urgência e impacto seguem como números, e o grupo vai pelo sys_id.
    expect(new URL(criar![0]).searchParams.get("sysparm_input_display_value")).toBeNull();
    expect(JSON.parse(criar![1].body as string)).toMatchObject({ correlation_id: ID, correlation_display: "GovernorWeb", urgency: "1", impact: "1", assignment_group: GRUPO });
    // O grupo é resolvido uma vez só.
    await enviar(alerta);
    expect(chamadas(f).filter(([u]) => u.includes("sys_user_group"))).toHaveLength(1);
    const semGrupo = vi.fn(async (url: string) => (url.includes("sys_user_group") ? json(200, { result: [] }) : json(200, { result: [] })));
    expect(await criarClienteServiceNow(snow, null, semGrupo as unknown as typeof fetch)(alerta)).toEqual({ ok: false, erro: "grupo de atribuição não encontrado" });
    expect(corpoServiceNow({ ...snow, grupo: null }, alerta, null)).not.toHaveProperty("assignment_group");
    const achou = vi.fn(async () => json(200, { result: [{ sys_id: "x" }] }));
    expect(await criarClienteServiceNow({ ...snow, grupo: null }, null, achou as unknown as typeof fetch)(alerta)).toEqual({ ok: true, erro: null });
    expect(achou).toHaveBeenCalledTimes(1);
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
        updateMany: async ({ where, data }: { where: { id?: { in: string[] }; criadoEm?: { lt: Date } }; data: Partial<Linha> }) => {
          const alvo = linhas.filter((x) => x.estado === "PENDENTE" && (where.id ? where.id.in.includes(x.id) : true) && (where.criadoEm ? x.criadoEm < where.criadoEm.lt : true));
          for (const l of alvo) Object.assign(l, data);
          return { count: where.criadoEm ? alvo.length : 0 };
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
    const enviar = vi.fn(async (a: AlertaParaEnvio) => (a.id === "a" ? { ok: true, erro: null } : { ok: false, erro: "HTTP 503" }));
    expect(await entregarAlertas(banco(linhas), "org", "WEBHOOK", enviar, () => agora)).toEqual({ enviados: 1, falhas: 1, interrompido: false, tempoEsgotado: false, expirados: 0 });
    expect(linhas[0]).toMatchObject({ estado: "ENVIADO", tentativas: 1, ultimoErro: null });
    expect(linhas[1]).toMatchObject({ estado: "PENDENTE", tentativas: 1, ultimoErro: "HTTP 503" });
    expect(linhas[1]?.proximaTentativaEm.getTime()).toBe(agora.getTime() + 5 * 60_000);
  });
  it("desiste depois do máximo de tentativas", async () => {
    const linhas = [linha("c", MAX_TENTATIVAS - 1)];
    await entregarAlertas(banco(linhas), "org", "WEBHOOK", async () => ({ ok: false, erro: "HTTP 500" }), () => agora);
    expect(linhas[0]).toMatchObject({ estado: "FALHOU", tentativas: MAX_TENTATIVAS });
  });
  it("o mais grave sai primeiro, mesmo atrás de uma rajada mais antiga", async () => {
    const linhas = [linha("velho-1", 0, "MEDIA", 30), linha("velho-2", 0, "ALTA", 20), linha("critico", 0, "CRITICA", 1)];
    const ordem: string[] = [];
    await entregarAlertas(banco(linhas), "org", "WEBHOOK", async (a) => (ordem.push(a.id), { ok: true, erro: null }), () => agora);
    expect(ordem).toEqual(["critico", "velho-2", "velho-1"]);
  });
  it("receptor que não responde: para no primeiro tempo esgotado e devolve o resto à fila", async () => {
    const linhas = [linha("x", 0, "ALTA", 3), linha("y", 0, "ALTA", 2), linha("z", 0, "ALTA", 1)];
    const enviar = vi.fn(async () => ({ ok: false, erro: "consulta do chamado: tempo esgotado", tempoEsgotado: true }));
    const r = await entregarAlertas(banco(linhas), "org", "JIRA", enviar, () => agora);
    expect(r).toEqual({ enviados: 0, falhas: 1, interrompido: true, tempoEsgotado: true, expirados: 0 });
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(linhas[1]?.proximaTentativaEm).toEqual(agora);
    expect(linhas[2]?.proximaTentativaEm).toEqual(agora);
  });
  it("orçamento de tempo esgotado: o que sobrou volta para a fila sem esperar a reserva", async () => {
    const linhas = [linha("p", 0, "ALTA", 2), linha("q", 0, "ALTA", 1)];
    const r = await entregarAlertas(banco(linhas), "org", "WEBHOOK", async () => ({ ok: true, erro: null }), () => agora, -1);
    expect(r.interrompido).toBe(true);
    expect(linhas.every((l) => l.estado === "PENDENTE" && l.proximaTentativaEm.getTime() === agora.getTime())).toBe(true);
  });
  it("pendência com mais de 24 h (canal religado, coletor parado) expira em vez de sair", async () => {
    const linhas = [linha("velha", 0, "ALTA", 25 * 60), linha("nova", 0, "ALTA", 5)];
    const enviados: string[] = [];
    const r = await entregarAlertas(banco(linhas), "org", "JIRA", async (a) => (enviados.push(a.id), { ok: true, erro: null }), () => agora);
    expect(r.expirados).toBe(1);
    expect(enviados).toEqual(["nova"]);
    expect(linhas[0]).toMatchObject({ estado: "FALHOU" });
    expect(linhas[0]?.ultimoErro).toMatch(/^expirado/);
  });
  it("rodada: disjuntor por canal entre organizações e orçamento total", () => {
    let t = 0;
    const rodada = criarRodada(1000, () => t);
    expect(rodada.pode("JIRA")).toBe(true);
    rodada.registrar("JIRA", { tempoEsgotado: true });
    rodada.registrar("EMAIL", { tempoEsgotado: false });
    expect(rodada.pode("JIRA")).toBe(false);
    expect(rodada.pode("EMAIL")).toBe(true);
    expect(rodada.suspensos()).toEqual(["JIRA"]);
    t = 1001;
    expect(rodada.pode("EMAIL")).toBe(false);
  });
  it("espera de 5, 10, 20, 40 minutos, até 6 horas", () => {
    expect([1, 2, 3, 4, 20].map((t) => (proximaTentativa(t, agora).getTime() - agora.getTime()) / 60_000)).toEqual([5, 10, 20, 40, 360]);
  });
});
