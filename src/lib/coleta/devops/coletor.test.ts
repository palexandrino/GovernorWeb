import { describe, expect, it } from "vitest";
import { criarFetchSomenteLeitura } from "../http-somente-leitura";
import { AGORA, criarFetchFalso, rotasDevOps } from "@/test/graph-falso";
import { criarClienteDevOps, organizacaoDevOpsValida } from "./cliente";
import { coletarDevOps } from "./coletor";

function cliente(rotas = rotasDevOps) {
  const falso = criarFetchFalso(rotas);
  const c = criarClienteDevOps({ organizacao: "empresa-demo", token: async () => "t", fetchImpl: criarFetchSomenteLeitura(falso.fetchFalso), esperar: async () => {} });
  return { c, chamadas: falso.chamadas };
}

describe("conector Azure DevOps", () => {
  it("lê usuários paginados com nível de acesso, situação e último acesso", async () => {
    const { c, chamadas } = cliente();
    const s = await coletarDevOps(c, "empresa-demo");
    expect(s.contas.map((x) => x.login).sort()).toEqual(["ana.souza@empresa-demo.com.br", "bruno.lima@empresa-demo.com.br", "consultor@parceiro-demo.com", "diego.rocha@empresa-demo.com.br"]);
    const ext = s.contas.find((x) => x.idExterno === "aad.ext");
    expect(ext).toMatchObject({ tipo: "CONVIDADO", habilitada: false, ultimoLoginEm: null });
    expect(s.contas.find((x) => x.idExterno === "aad.bruno")?.dados.nivelAcesso).toBe("Basic + Test Plans");
    expect(chamadas.every((x) => x.metodo === "GET")).toBe(true);
    expect(chamadas.some((x) => x.url.includes("continuationToken=pagina-2"))).toBe(true);
    void AGORA;
  });

  it("lê só grupos do próprio DevOps, com membros diretos, e marca administradores", async () => {
    const { c } = cliente();
    const s = await coletarDevOps(c, "empresa-demo");
    expect(s.grupos.map((g) => g.idExterno).sort()).toEqual(["vssgp.contrib", "vssgp.padm", "vssgp.pca"]);
    // Grupo aninhado (aadgp) não vira membro
    expect(s.grupos.find((g) => g.idExterno === "vssgp.contrib")?.membros.sort()).toEqual(["aad.ana", "aad.ext"]);
    expect(s.papeis).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ contaIdExterno: "aad.diego", papelNome: "Project Collection Administrators", privilegiado: true }),
        expect.objectContaining({ contaIdExterno: "aad.ana", papelNome: "Project Administrators", escopo: "Projeto Pagamentos" }),
      ]),
    );
  });

  it("sem permissão nos grupos, a coleta falha inteira (não apaga grupos e admins já salvos)", async () => {
    const { c } = cliente({ ...rotasDevOps, "GET vssps.dev.azure.com/empresa-demo/_apis/graph/groups": { status: 403, corpo: {} } });
    await expect(coletarDevOps(c, "empresa-demo")).rejects.toThrow(/sem permissão/);
  });

  it("resposta 203 (página de login do DevOps) é tratada como permissão negada", async () => {
    const { c } = cliente({ ...rotasDevOps, "GET vsaex.dev.azure.com/empresa-demo/_apis/userentitlements": { status: 203, corpo: {} } });
    await expect(coletarDevOps(c, "empresa-demo")).rejects.toThrow(/sem permissão/);
  });

  it("acima do limite de grupos, falha em vez de truncar (truncar apagaria grupos e admins salvos)", async () => {
    const muitos = Array.from({ length: 1001 }, (_, i) => ({ descriptor: `vssgp.g${i}`, displayName: `G${i}`, principalName: `[P]\\G${i}`, origin: "vsts" }));
    const { c } = cliente({ ...rotasDevOps, "GET vssps.dev.azure.com/empresa-demo/_apis/graph/groups": { corpo: { value: muitos } } });
    await expect(coletarDevOps(c, "empresa-demo")).rejects.toThrow(/acima do limite/);
  });

  it("grupo apagado entre a listagem e a leitura dos membros (404) sai do snapshot", async () => {
    const { c } = cliente({ ...rotasDevOps, "GET vssps.dev.azure.com/empresa-demo/_apis/graph/Memberships/vssgp.contrib": { status: 404, corpo: {} } });
    const s = await coletarDevOps(c, "empresa-demo");
    expect(s.grupos.map((g) => g.idExterno).sort()).toEqual(["vssgp.padm", "vssgp.pca"]);
  });

  it("lista de usuários vazia falha a coleta (não marca todas as contas como removidas)", async () => {
    const { c } = cliente({ ...rotasDevOps, "GET vsaex.dev.azure.com/empresa-demo/_apis/userentitlements": { corpo: { items: [], continuationToken: null } } });
    await expect(coletarDevOps(c, "empresa-demo")).rejects.toThrow(/lista vazia/);
  });

  it("admin da coleção só pelo grupo com o prefixo da organização; descritor estranho é ignorado", async () => {
    const grupos = {
      value: [
        { descriptor: "vssgp.falso", displayName: "Project Collection Administrators", principalName: "[Projeto]\\Project Collection Administrators", origin: "vsts" },
        { descriptor: "..", displayName: "X", principalName: "[empresa-demo]\\X", origin: "vsts" },
      ],
    };
    const { c, chamadas } = cliente({
      ...rotasDevOps,
      "GET vssps.dev.azure.com/empresa-demo/_apis/graph/groups": { corpo: grupos },
      "GET vssps.dev.azure.com/empresa-demo/_apis/graph/Memberships/vssgp.falso": { corpo: { value: [{ memberDescriptor: "aad.ana" }] } },
    });
    const s = await coletarDevOps(c, "empresa-demo");
    expect(s.papeis.filter((p) => p.papelNome === "Project Collection Administrators")).toEqual([]);
    expect(chamadas.some((x) => x.url.includes("/Memberships/..") || x.url.endsWith("/graph/"))).toBe(false);
  });

  it("valida o nome da organização antes de montar a URL", () => {
    expect(organizacaoDevOpsValida("empresa-demo")).toBe(true);
    for (const ruim of ["", "-x", "x-", "org/../outra", "org?x=1", "a".repeat(51), "org.evil.com"]) expect(organizacaoDevOpsValida(ruim)).toBe(false);
  });
});
