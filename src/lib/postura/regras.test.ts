import { describe, expect, it } from "vitest";
import { avaliarPostura, avaliarRecursos, type AplicativoPostura, type ContaPostura, type DispositivoPostura } from "./regras";

const GA = "62e90394-69f5-4237-9190-012177145e10";
const AGORA = new Date("2026-12-30T12:00:00Z");
const diasAtras = (n: number) => new Date(AGORA.getTime() - n * 86_400_000);
const admin = { papelIdExterno: GA, papelNome: "Global Administrator", atribuicao: "ATIVA", privilegiado: true };

const conta = (id: string, extra: Partial<ContaPostura> = {}): ContaPostura => ({
  id, conectorId: "ms", conectorTipo: "MICROSOFT", pessoaId: null, login: `${id}@empresa-demo.com.br`, nomeExibicao: id, tipo: "USUARIO",
  habilitada: true, removidaEm: null, ultimoLoginEm: diasAtras(1), criadaNaOrigemEm: diasAtras(400), mfaRegistrado: true,
  mfaResistentePhishing: true, licencas: 0, papeis: [], ...extra,
});

const regras = (contas: ContaPostura[]) => avaliarPostura(contas, AGORA).map((k) => `${k.regra}:${k.chave}:${k.severidade}`).sort();

describe("Azure DevOps na postura", () => {
  const dev = (id: string, extra: Partial<ContaPostura> = {}) => conta(id, { conectorId: "dv", conectorTipo: "AZURE_DEVOPS", mfaRegistrado: null, mfaResistentePhishing: null, ...extra });

  it("licença pendente ou remoção no DevOps não torna órfã a conta ativa do Entra", () => {
    const r = regras([conta("ana", { pessoaId: "p1" }), dev("ana-dv", { pessoaId: "p1", habilitada: false }), dev("bia-dv", { pessoaId: "p2", removidaEm: diasAtras(1) }), conta("bia", { pessoaId: "p2" })]);
    expect(r.filter((x) => x.startsWith("CONTA_ORFA"))).toEqual([]);
  });

  it("desativado no Entra e ativo no DevOps como admin da coleção: órfã crítica", () => {
    const pca = { papelIdExterno: "devops:project-collection-administrators", papelNome: "Project Collection Administrators", atribuicao: "ATIVA", privilegiado: true };
    const r = regras([conta("diego", { pessoaId: "p3", habilitada: false }), dev("diego-dv", { pessoaId: "p3", papeis: [pca] })]);
    expect(r).toContain("CONTA_ORFA:diego-dv:CRITICA");
  });

  it("licença do DevOps nunca usada há mais de 90 dias entra como inativa", () => {
    expect(regras([dev("nunca", { ultimoLoginEm: null, criadaNaOrigemEm: diasAtras(120) })])).toContain("CONTA_INATIVA:nunca:MEDIA");
  });
});

describe("postura de identidade", () => {
  it("admin sem MFA é crítico; com MFA fraco é alto; com FIDO2 não gera nada", () => {
    const r = regras([conta("a", { papeis: [admin], mfaRegistrado: false }), conta("b", { papeis: [admin], mfaResistentePhishing: false }), conta("c", { papeis: [admin] })]);
    expect(r).toContain("ADMIN_SEM_MFA:a:CRITICA");
    expect(r).toContain("ADMIN_SEM_MFA_FORTE:b:ALTA");
    expect(r.some((x) => x.includes(":c:"))).toBe(false);
  });

  it("MFA desconhecido não vira 'sem MFA'", () => {
    expect(regras([conta("x", { papeis: [admin], mfaRegistrado: null, mfaResistentePhishing: null }), conta("y", { papeis: [admin] })])).toEqual([]);
  });

  it("conta global admin: menos de 2 ou mais de 8", () => {
    expect(regras([conta("so", { papeis: [admin] })])).toContain("GLOBAL_ADMIN_MINIMO:ms:MEDIA");
    const nove = Array.from({ length: 9 }, (_, i) => conta(`g${i}`, { papeis: [admin] }));
    expect(regras(nove)).toContain("GLOBAL_ADMIN_EXCESSO:ms:ALTA");
  });

  it("inatividade só quando a fonte informa o último login; convidado antigo e privilegiado", () => {
    const r = regras([
      conta("velha", { ultimoLoginEm: diasAtras(120) }),
      conta("sem-dado", { ultimoLoginEm: null }),
      conta("guest", { tipo: "CONVIDADO", ultimoLoginEm: diasAtras(200), papeis: [admin] }),
      conta("outro", { papeis: [admin] }),
    ]);
    expect(r).toContain("CONTA_INATIVA:velha:MEDIA");
    expect(r.some((x) => x.includes("sem-dado"))).toBe(false);
    expect(r).toContain("CONVIDADO_ANTIGO:guest:MEDIA");
    expect(r).toContain("CONVIDADO_PRIVILEGIADO:guest:ALTA");
  });

  it("conta órfã: desabilitada numa fonte e ativa em outra (crítica se for admin)", () => {
    const r = regras([
      conta("entra", { pessoaId: "p1", habilitada: false }),
      conta("google", { pessoaId: "p1", conectorId: "gg", conectorTipo: "GOOGLE", papeis: [{ ...admin, papelIdExterno: "super", papelNome: "Super Admin" }] }),
      conta("aa", { papeis: [admin] }),
      conta("bb", { papeis: [admin] }),
    ]);
    expect(r).toContain("CONTA_ORFA:google:CRITICA");
  });

  it("licença em conta desabilitada e role permanente quando o tenant usa PIM", () => {
    const secAdmin = { papelIdExterno: "194ae4cb-b126-40b2-bd5b-6091b380977d", papelNome: "Security Administrator", atribuicao: "ATIVA", privilegiado: true };
    const r = regras([
      conta("lic", { habilitada: false, licencas: 2 }),
      conta("perm", { papeis: [secAdmin] }),
      conta("pim", { papeis: [{ ...admin, atribuicao: "ELEGIVEL" }] }),
      conta("g1", { papeis: [admin] }),
      conta("g2", { papeis: [admin] }),
    ]);
    expect(r).toContain("LICENCA_EM_CONTA_DESABILITADA:lic:BAIXA");
    expect(r).toContain("PRIVILEGIO_PERMANENTE:perm:MEDIA");
  });

  it("autenticação legada: alta para admin, média para os demais", () => {
    const r = regras([conta("imap", { loginsLegados: 3 }), conta("adm", { loginsLegados: 1, papeis: [admin] }), conta("adm2", { papeis: [admin] })]);
    expect(r).toContain("AUTENTICACAO_LEGADA:imap:MEDIA");
    expect(r).toContain("AUTENTICACAO_LEGADA:adm:ALTA");
  });
});

describe("regras de aplicativos e devices", () => {
  const emDias = (n: number) => new Date(AGORA.getTime() + n * 86_400_000);
  const cred = (id: string, tipo: string, inicio: number, fim: number) => ({ idExterno: id, tipo, nome: null, inicio: emDias(inicio), fim: emDias(fim) });
  const app = (extra: Partial<AplicativoPostura>): AplicativoPostura => ({ id: "a1", conectorId: "ms", nome: "App", tipo: "REGISTRO", donos: ["dono@empresa-demo.com.br"], credenciais: [], ...extra });
  const disp = (extra: Partial<DispositivoPostura>): DispositivoPostura => ({
    id: "d1", conectorId: "ms", nome: "NB", gerenciado: true, habilitado: true, criptografado: true, conformidade: "CONFORME", ultimoContatoEm: emDias(-1), contaId: "c1", pessoaId: "p1", ...extra,
  });
  const regras = (k: { regra: string }[]) => k.map((x) => x.regra).sort();

  it("vencida sem outra válida é ALTA; com outra válida é BAIXA", () => {
    const sozinha = avaliarRecursos([app({ credenciais: [cred("s1", "SEGREDO", -100, -1)] })], [], AGORA);
    expect(sozinha).toEqual([expect.objectContaining({ regra: "CREDENCIAL_VENCIDA", severidade: "ALTA", chave: "a1:s1" })]);
    const comOutra = avaliarRecursos([app({ credenciais: [cred("s1", "SEGREDO", -100, -1), cred("c1", "CERTIFICADO", -1, 300)] })], [], AGORA);
    expect(comOutra.find((k) => k.regra === "CREDENCIAL_VENCIDA")?.severidade).toBe("BAIXA");
  });

  it("aponta vencimento em 30 dias, segredo longo e app sem dono", () => {
    const k = avaliarRecursos([app({ donos: [], credenciais: [cred("s1", "SEGREDO", -10, 20), cred("s2", "SEGREDO", -10, 700), cred("c1", "CERTIFICADO", -10, 700)] })], [], AGORA);
    expect(regras(k)).toEqual(["APLICATIVO_SEM_DONO", "CREDENCIAL_VENCENDO", "SEGREDO_VALIDADE_LONGA"]);
  });

  it("service principal sem dono não gera constatação de dono (o dono fica no registro)", () => {
    expect(avaliarRecursos([app({ tipo: "SERVICE_PRINCIPAL", donos: [], credenciais: [cred("c1", "CERTIFICADO", -1, 200)] })], [], AGORA)).toEqual([]);
  });

  it("devices: sem criptografia, fora de conformidade e sem contato apontam a pessoa; desabilitado é ignorado", () => {
    const k = avaliarRecursos([], [disp({ criptografado: false, conformidade: "NAO_CONFORME", ultimoContatoEm: emDias(-45) })], AGORA);
    expect(regras(k)).toEqual(["DISPOSITIVO_NAO_CONFORME", "DISPOSITIVO_SEM_CONTATO", "DISPOSITIVO_SEM_CRIPTOGRAFIA"]);
    expect(k.every((x) => x.pessoaId === "p1" && x.contaId === "c1")).toBe(true);
    expect(avaliarRecursos([], [disp({ habilitado: false, criptografado: false })], AGORA)).toEqual([]);
    // Valor desconhecido (null) não vira constatação
    expect(avaliarRecursos([], [disp({ criptografado: null, gerenciado: null, ultimoContatoEm: emDias(-90) })], AGORA)).toEqual([]);
  });
});
