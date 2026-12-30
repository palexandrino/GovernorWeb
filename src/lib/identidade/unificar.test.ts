import { describe, expect, it } from "vitest";
import { planejarUnificacao, situacaoDaPessoa, type ContaParaUnificar } from "./unificar";

const conta = (id: string, extra: Partial<ContaParaUnificar>): ContaParaUnificar => ({
  id, pessoaId: null, email: null, login: null, matricula: null, nomeExibicao: id, tipo: "USUARIO", habilitada: true, removidaEm: null, ...extra,
});

describe("unificação de pessoas", () => {
  it("une contas de fontes diferentes pelo e-mail e pela matrícula", () => {
    const plano = planejarUnificacao(
      [
        conta("entra-ana", { email: "ana@empresa-demo.com.br", matricula: "1001" }),
        conta("google-ana", { email: "ana@empresa-demo.com.br" }),
        conta("ad-ana", { login: "asouza", matricula: "1001" }),
      ],
      [],
    );
    expect(plano.novas).toHaveLength(1);
    expect(new Set(plano.vinculos.map((v) => v.destino)).size).toBe(1);
    expect(plano.vinculos).toHaveLength(3);
  });

  it("usa pessoa existente, ignora contas de serviço e não repete vínculo já feito", () => {
    const plano = planejarUnificacao(
      [
        conta("c1", { email: "bruno@empresa-demo.com.br", pessoaId: "p-bruno" }),
        conta("c2", { login: "bruno@empresa-demo.com.br" }),
        conta("svc", { email: "backup@empresa-demo.com.br", tipo: "SERVICO" }),
      ],
      [{ id: "p-bruno", emailPrincipal: "bruno@empresa-demo.com.br", matricula: null }],
    );
    expect(plano.novas).toHaveLength(0);
    expect(plano.vinculos).toEqual([{ contaId: "c2", destino: "p-bruno" }]);
  });

  it("não une pessoas diferentes que só compartilham a matrícula (fontes diferentes)", () => {
    const plano = planejarUnificacao(
      [conta("google-1001", { email: "rui@outra-empresa.com.br", matricula: "1001" })],
      [{ id: "p-ana", emailPrincipal: "ana@empresa-demo.com.br", matricula: "1001" }],
    );
    expect(plano.vinculos).toEqual([]);
    expect(plano.conflitos).toEqual(["google-1001"]);
  });

  it("não vincula quando matrícula e e-mail apontam para pessoas diferentes", () => {
    const plano = planejarUnificacao(
      [conta("c1", { email: "bruno@empresa-demo.com.br", matricula: "1001" })],
      [
        { id: "p-ana", emailPrincipal: null, matricula: "1001" },
        { id: "p-bruno", emailPrincipal: "bruno@empresa-demo.com.br", matricula: null },
      ],
    );
    expect(plano.vinculos).toEqual([]);
    expect(plano.conflitos).toEqual(["c1"]);
  });

  it("detecta o conflito também entre contas novas da mesma rodada", () => {
    const plano = planejarUnificacao(
      [conta("entra-ana", { email: "ana@empresa-demo.com.br", matricula: "1001" }), conta("google-rui", { email: "rui@empresa-demo.com.br", matricula: "1001" })],
      [],
    );
    expect(plano.novas).toHaveLength(1);
    expect(plano.conflitos).toEqual(["google-rui"]);
  });

  it("calcula a situação pelas contas", () => {
    expect(situacaoDaPessoa([{ habilitada: true, removidaEm: null }, { habilitada: false, removidaEm: null }])).toBe("ATIVA");
    expect(situacaoDaPessoa([{ habilitada: false, removidaEm: null }, { habilitada: true, removidaEm: new Date() }])).toBe("INATIVA");
    expect(situacaoDaPessoa([])).toBe("DESCONHECIDA");
  });
});
