import { describe, expect, it } from "vitest";
import { criarFetchSomenteLeitura } from "../http-somente-leitura";
import { AGORA, criarFetchFalso, rotasDevOps } from "@/test/graph-falso";
import { criarClienteDevOps, organizacaoDevOpsValida } from "./cliente";
import { coletarDevOps } from "./coletor";

function cliente(rotas = rotasDevOps, maxPaginas?: number) {
  const falso = criarFetchFalso(rotas);
  const c = criarClienteDevOps({ organizacao: "empresa-demo", token: async () => "t", fetchImpl: criarFetchSomenteLeitura(falso.fetchFalso), esperar: async () => {}, maxPaginas });
  return { c, chamadas: falso.chamadas };
}

describe("conector Azure DevOps", () => {
  it("lê usuários paginados com nível de acesso, situação e último acesso", async () => {
    const { c, chamadas } = cliente();
    const s = await coletarDevOps(c, "empresa-demo");
    expect(s.contas.map((x) => x.login).sort()).toEqual(["ana.souza@empresa-demo.com.br", "bruno.lima@empresa-demo.com.br", "carla.mendes@empresa-demo.com.br", "consultor@parceiro-demo.com", "diego.rocha@empresa-demo.com.br"]);
    expect(s.contas.find((x) => x.idExterno === "msa.carla")?.dados).toMatchObject({ origem: "msa" });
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

  it("registra os grupos do Entra aninhados nos grupos de administração (para a derivação)", async () => {
    const { c } = cliente();
    const s = await coletarDevOps(c, "empresa-demo");
    expect(s.grupos.find((g) => g.idExterno === "vssgp.pca")?.dados).toEqual({
      papelAdmin: { papelIdExterno: "devops:project-collection-administrators", papelNome: "Project Collection Administrators", escopo: "Organização do Azure DevOps" },
      gruposEntra: [{ objectId: "g-ti", nome: "TI" }],
    });
    // Grupo que não é de administração não carrega metadados; grupo do Entra não vira membro direto.
    expect(s.grupos.find((g) => g.idExterno === "vssgp.contrib")?.dados).toBeUndefined();
    expect(s.grupos.find((g) => g.idExterno === "vssgp.pca")?.membros).toEqual(["aad.diego"]);
  });

  it("lê o log de auditoria em OCSF, só com metadados, e para em hasMore: false", async () => {
    const { c, chamadas } = cliente();
    const s = await coletarDevOps(c, "empresa-demo", { eventosDesde: new Date("2026-12-20T00:00:00Z") });
    expect(s.eventos.map((e) => e.idExterno)).toEqual(["aud-1", "aud-2"]);
    const pat = s.eventos.find((e) => e.idExterno === "aud-1");
    expect(pat).toMatchObject({ classeUid: 3005, fonte: "DEVOPS_AUDITORIA", atorLogin: "diego.rocha@empresa-demo.com.br", ip: "198.51.100.9", resultado: "SUCESSO" });
    // Só o tipo de autenticação, sem o id da autorização
    expect(pat?.detalhes.autenticacao).toBe("UserAuthToken");
    expect(JSON.stringify(s.eventos)).not.toContain("não deve ser copiado");
    const urls = chamadas.filter((x) => x.url.includes("auditservice"));
    expect(urls).toHaveLength(1);
    expect(urls[0]?.url).toContain("startTime=2026-12-20T00%3A00%3A00.000Z");
  });

  it("sem permissão de auditoria (ou auditoria desligada), vira aviso e o resto da coleta segue", async () => {
    for (const status of [403, 404]) {
      const { c } = cliente({ ...rotasDevOps, "GET auditservice.dev.azure.com/empresa-demo/_apis/audit/auditlog": { status, corpo: {} } });
      const s = await coletarDevOps(c, "empresa-demo", { eventosDesde: new Date("2026-12-20T00:00:00Z") });
      expect(s.eventos).toEqual([]);
      expect(s.contas.length).toBeGreaterThan(0);
      expect(s.avisos.join(" ")).toMatch(/View audit log/);
    }
  });

  const AUDIT = "GET auditservice.dev.azure.com/empresa-demo/_apis/audit/auditlog";
  const desde = { eventosDesde: new Date("2026-12-20T00:00:00Z") };

  it("auditoria: IP inválido vira nulo, caractere de controle sai e o nome de exibição nunca vira login", async () => {
    const entrada = { id: "x1", timestamp: "2026-12-29T10:00:00Z", actorDisplayName: "ana.souza@empresa-demo.com.br", ipAddress: "203.0.113.5:443", details: "Criou\u0000 o repo", area: "Git" };
    const { c } = cliente({ ...rotasDevOps, [AUDIT]: { corpo: { decoratedAuditLogEntries: [entrada], hasMore: false } } });
    const [e] = (await coletarDevOps(c, "empresa-demo", desde)).eventos;
    expect(e).toMatchObject({ ip: null, atorLogin: null, atividade: "Criou  o repo", classeUid: 6003 });
    expect(e?.detalhes.ator).toBe("ana.souza@empresa-demo.com.br");
  });

  it("auditoria em várias páginas (hasMore: true) segue o continuationToken", async () => {
    const pagina = (url: URL) =>
      url.searchParams.get("continuationToken") === "p2"
        ? { corpo: { decoratedAuditLogEntries: [{ id: "b", timestamp: "2026-12-29T10:00:00Z", actorUPN: "ana.souza@empresa-demo.com.br" }], hasMore: false } }
        : { corpo: { decoratedAuditLogEntries: [{ id: "a", timestamp: "2026-12-28T10:00:00Z", actorUPN: "ana.souza@empresa-demo.com.br" }], continuationToken: "p2", hasMore: true } };
    const { c } = cliente({ ...rotasDevOps, [AUDIT]: pagina });
    expect((await coletarDevOps(c, "empresa-demo", desde)).eventos.map((e) => e.idExterno)).toEqual(["a", "b"]);
  });

  it("auditoria acima do limite de páginas ou com erro inesperado vira aviso; o inventário é gravado", async () => {
    let n = 0;
    const semFim = () => ({ corpo: { decoratedAuditLogEntries: [{ id: `e${n}`, timestamp: "2026-12-28T10:00:00Z" }], continuationToken: `t${n++}`, hasMore: true } });
    for (const rota of [semFim, { status: 500, corpo: {} }]) {
      const { c } = cliente({ ...rotasDevOps, [AUDIT]: rota }, 20);
      const s = await coletarDevOps(c, "empresa-demo", desde);
      expect(s.eventos).toEqual([]);
      expect(s.grupos.length).toBeGreaterThan(0);
      expect(s.avisos.join(" ")).toMatch(/auditoria do Azure DevOps não lida nesta coleta/);
    }
  });

  it("mais de 500 grupos do Entra num grupo de admin: guarda os 500 primeiros e avisa (sem derrubar a coleta)", async () => {
    const aad = Array.from({ length: 501 }, (_, i) => ({ descriptor: `aadgp.g${i}`, displayName: `G${i}`, origin: "aad", originId: `obj-${i}` }));
    const grupos = (rotasDevOps["GET vssps.dev.azure.com/empresa-demo/_apis/graph/groups"] as { corpo: { value: unknown[] } }).corpo.value;
    const { c } = cliente({
      ...rotasDevOps,
      "GET vssps.dev.azure.com/empresa-demo/_apis/graph/groups": { corpo: { value: [...grupos, ...aad] } },
      "GET vssps.dev.azure.com/empresa-demo/_apis/graph/Memberships/vssgp.pca": { corpo: { value: aad.map((g) => ({ memberDescriptor: g.descriptor })) } },
    });
    const s = await coletarDevOps(c, "empresa-demo");
    expect(s.grupos.find((g) => g.idExterno === "vssgp.pca")?.dados?.gruposEntra).toHaveLength(500);
    expect(s.avisos.join(" ")).toMatch(/501 grupos do Entra/);
  });

  it("sem janela de eventos (teste de acesso), não lê a auditoria", async () => {
    const { c, chamadas } = cliente();
    await coletarDevOps(c, "empresa-demo");
    expect(chamadas.some((x) => x.url.includes("auditservice"))).toBe(false);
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
