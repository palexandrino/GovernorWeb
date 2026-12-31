import { describe, expect, it } from "vitest";
import { lerPapeisFoto, situacaoRevogacao } from "./regras";

const ga = { id: "role-ga", papel: "Global Administrator", escopo: "/", atribuicao: "ATIVA" };

describe("revisão de acesso: conferência da revogação", () => {
  it("conta removida ou desabilitada: aplicada; conta sem coleta (conector removido): indeterminada", () => {
    expect(situacaoRevogacao("CONVIDADOS", [], undefined)).toBe("INDETERMINADA");
    expect(situacaoRevogacao("CONVIDADOS", [], { removida: true, habilitada: true, papeis: new Set() })).toBe("APLICADA");
    expect(situacaoRevogacao("INATIVAS_90D", [], { removida: false, habilitada: false, papeis: new Set() })).toBe("APLICADA");
    expect(situacaoRevogacao("CONVIDADOS", [], { removida: false, habilitada: true, papeis: new Set() })).toBe("PENDENTE");
  });
  it("privilegiadas: basta perder as roles da foto; role ainda presente mantém pendente", () => {
    expect(situacaoRevogacao("PRIVILEGIADAS", [ga], { removida: false, habilitada: true, papeis: new Set(["role-ga|/"]) })).toBe("PENDENTE");
    expect(situacaoRevogacao("PRIVILEGIADAS", [ga], { removida: false, habilitada: true, papeis: new Set(["role-outra|/"]) })).toBe("APLICADA");
    // A mesma role com outro escopo não é a revisada.
    expect(situacaoRevogacao("PRIVILEGIADAS", [ga], { removida: false, habilitada: true, papeis: new Set(["role-ga|/administrativeUnits/x"]) })).toBe("APLICADA");
  });
  it("lê só o formato esperado da foto", () => {
    expect(lerPapeisFoto([ga, { papel: 1 }, null, "x"])).toEqual([ga]);
    expect(lerPapeisFoto({ nao: "lista" })).toEqual([]);
  });
});

describe("foto cortada em 30 roles", () => {
  it("só dá por aplicada sem nenhuma role privilegiada", () => {
    expect(situacaoRevogacao("PRIVILEGIADAS", [ga], { removida: false, habilitada: true, papeis: new Set(["role-31|/"]) }, true)).toBe("PENDENTE");
    expect(situacaoRevogacao("PRIVILEGIADAS", [ga], { removida: false, habilitada: true, papeis: new Set() }, true)).toBe("APLICADA");
  });
});
