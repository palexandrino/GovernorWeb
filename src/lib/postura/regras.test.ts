import { describe, expect, it } from "vitest";
import { avaliarPostura, type ContaPostura } from "./regras";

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
