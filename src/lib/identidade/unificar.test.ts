import { describe, expect, it } from "vitest";
import { planejarUnificacao, situacaoDaPessoa, type ContaParaUnificar } from "./unificar";

const conta = (id: string, extra: Partial<ContaParaUnificar>): ContaParaUnificar => ({
  id, pessoaId: null, email: null, login: null, matricula: null, nomeExibicao: id, tipo: "USUARIO", habilitada: true, removidaEm: null, ...extra,
});

describe("unificação de pessoas", () => {
  it("âncora pelo objectId: segue a pessoa da conta do Entra, mesmo com e-mail de outra pessoa", () => {
    const plano = planejarUnificacao(
      [
        conta("entra-ana", { email: "ana@empresa-demo.com.br", pessoaId: "p-ana" }),
        conta("entra-convidado", { email: "parceiro@externo.test", tipo: "CONVIDADO", pessoaId: "p-parceiro" }),
        // Convidado externo no DevOps com o e-mail da Ana: vai para a pessoa do convidado
        conta("devops-ext", { email: "ana@empresa-demo.com.br", tipo: "CONVIDADO", ancoraContaId: "entra-convidado" }),
      ],
      [
        { id: "p-ana", emailPrincipal: "ana@empresa-demo.com.br", matricula: null },
        { id: "p-parceiro", emailPrincipal: "parceiro@externo.test", matricula: null },
      ],
    );
    expect(plano.vinculos).toEqual([{ contaId: "devops-ext", destino: "p-parceiro" }]);
  });

  it("âncora que vira pessoa nova nesta rodada leva a conta junto", () => {
    const plano = planejarUnificacao([conta("devops-bia", { ancoraContaId: "entra-bia" }), conta("entra-bia", { email: "bia@empresa-demo.com.br" })], []);
    const destinoEntra = plano.vinculos.find((v) => v.contaId === "entra-bia")?.destino;
    expect(destinoEntra).toMatch(/^nova:/);
    expect(plano.vinculos.find((v) => v.contaId === "devops-bia")?.destino).toBe(destinoEntra);
  });

  it("âncora fora da lista (vínculo fixado à mão) e âncora em conflito", () => {
    const fixada = planejarUnificacao([conta("devops-caio", { ancoraContaId: "entra-caio" })], [], new Map([["entra-caio", "p-caio"]]));
    expect(fixada.vinculos).toEqual([{ contaId: "devops-caio", destino: "p-caio" }]);
    const conflito = planejarUnificacao(
      [conta("entra-x", { email: "x@empresa-demo.com.br", matricula: "9" }), conta("devops-x", { ancoraContaId: "entra-x", pessoaId: "p-antiga" })],
      [{ id: "p-m", emailPrincipal: "outro@empresa-demo.com.br", matricula: "9" }],
    );
    expect(conflito.conflitos).toEqual(["entra-x"]);
    expect(conflito.desvinculos).toEqual(["devops-x"]);
  });

  it("conta sem unificação automática (msa) não é ligada pelo e-mail e perde o vínculo antigo", () => {
    const plano = planejarUnificacao(
      [conta("msa-carla", { email: "carla@empresa-demo.com.br", pessoaId: "p-carla", semUnificacaoAutomatica: true })],
      [{ id: "p-carla", emailPrincipal: "carla@empresa-demo.com.br", matricula: null }],
    );
    expect(plano.vinculos).toEqual([]);
    expect(plano.desvinculos).toEqual(["msa-carla"]);
  });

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
