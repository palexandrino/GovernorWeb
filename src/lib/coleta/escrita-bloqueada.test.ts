/**
 * Gate da Fase 0: para cada conector, uma tentativa de escrita representativa
 * precisa ser barrada ANTES de chegar à rede. Um conector novo só entra no
 * produto com a sua linha nesta tabela.
 */
import { describe, expect, it, vi } from "vitest";
import { criarFetchSomenteLeitura } from "./http-somente-leitura";
import { ErroRequisicaoBloqueada } from "./politica-leitura";

const TENTATIVAS_DE_ESCRITA: ReadonlyArray<{ conector: string; metodo: string; url: string; corpo?: unknown }> = [
  { conector: "Entra ID: criar usuário", metodo: "POST", url: "https://graph.microsoft.com/v1.0/users", corpo: { displayName: "x" } },
  { conector: "Entra ID: desabilitar usuário", metodo: "PATCH", url: "https://graph.microsoft.com/v1.0/users/abc", corpo: { accountEnabled: false } },
  { conector: "Entra ID: apagar app", metodo: "DELETE", url: "https://graph.microsoft.com/v1.0/applications/abc" },
  { conector: "Entra ID: escrita escondida em $batch", metodo: "POST", url: "https://graph.microsoft.com/v1.0/$batch", corpo: { requests: [{ id: "1", method: "POST", url: "/groups/g/members/$ref" }] } },
  { conector: "M365: iniciar assinatura de auditoria", metodo: "POST", url: "https://manage.office.com/api/v1.0/t/activity/feed/subscriptions/start" },
  { conector: "Azure: criar recurso", metodo: "PUT", url: "https://management.azure.com/subscriptions/s/resourceGroups/rg?api-version=2024-03-01", corpo: { location: "brazilsouth" } },
  { conector: "Azure: atribuir role", metodo: "PUT", url: "https://management.azure.com/subscriptions/s/providers/Microsoft.Authorization/roleAssignments/r" },
  { conector: "Azure: desligar VM", metodo: "POST", url: "https://management.azure.com/subscriptions/s/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm/deallocate" },
  { conector: "Google: criar usuário", metodo: "POST", url: "https://admin.googleapis.com/admin/directory/v1/users", corpo: { primaryEmail: "x@y" } },
  { conector: "Google: suspender usuário", metodo: "PUT", url: "https://admin.googleapis.com/admin/directory/v1/users/x", corpo: { suspended: true } },
  { conector: "Google: apagar device", metodo: "DELETE", url: "https://admin.googleapis.com/admin/directory/v1/customer/c/devices/mobile/d" },
  { conector: "Azure DevOps: alterar permissão", metodo: "PATCH", url: "https://vsaex.dev.azure.com/org/_apis/userentitlements/u" },
  { conector: "Azure DevOps: criar PAT", metodo: "POST", url: "https://vssps.dev.azure.com/org/_apis/tokens/pats" },
  { conector: "Azure DevOps: criar stream de auditoria", metodo: "POST", url: "https://auditservice.dev.azure.com/org/_apis/audit/streams?daysToBackfill=0&api-version=7.1-preview.1" },
  { conector: "Azure DevOps: apagar stream de auditoria", metodo: "DELETE", url: "https://auditservice.dev.azure.com/org/_apis/audit/streams/1?api-version=7.1-preview.1" },
  // Fase 1a: operações de escrita vizinhas das leituras que os conectores fazem
  { conector: "Entra ID: atribuir role do diretório", metodo: "POST", url: "https://graph.microsoft.com/v1.0/roleManagement/directory/roleAssignments", corpo: { principalId: "u", roleDefinitionId: "r", directoryScopeId: "/" } },
  { conector: "Entra ID: adicionar membro a grupo", metodo: "POST", url: "https://graph.microsoft.com/v1.0/groups/g/members/$ref", corpo: { "@odata.id": "https://graph.microsoft.com/v1.0/directoryObjects/u" } },
  { conector: "Entra ID: revogar sessões", metodo: "POST", url: "https://graph.microsoft.com/v1.0/users/u/revokeSignInSessions" },
  { conector: "Entra ID: registrar método de MFA", metodo: "POST", url: "https://graph.microsoft.com/v1.0/users/u/authentication/phoneMethods", corpo: { phoneNumber: "+5521" } },
  { conector: "Google: adicionar membro a grupo", metodo: "POST", url: "https://admin.googleapis.com/admin/directory/v1/groups/g/members", corpo: { email: "x@y" } },
  { conector: "Google: atribuir role de admin", metodo: "POST", url: "https://admin.googleapis.com/admin/directory/v1/customer/my_customer/roleassignments", corpo: { roleId: "1", assignedTo: "u" } },
  { conector: "Google: forçar logout", metodo: "POST", url: "https://admin.googleapis.com/admin/directory/v1/users/u/signOut" },
  // Fase 1b: Azure DevOps (vizinhos das leituras de usuários, grupos e membros)
  { conector: "Azure DevOps: alterar licença", metodo: "PATCH", url: "https://vsaex.dev.azure.com/org/_apis/userentitlements/u?api-version=7.1", corpo: [{ op: "replace", path: "/accessLevel", value: { accountLicenseType: "express" } }] },
  { conector: "Azure DevOps: adicionar membro a grupo", metodo: "PUT", url: "https://vssps.dev.azure.com/org/_apis/graph/memberships/aad.u/vssgp.g?api-version=7.1-preview.1" },
  { conector: "Azure DevOps: remover usuário da organização", metodo: "DELETE", url: "https://vsaex.dev.azure.com/org/_apis/userentitlements/u?api-version=7.1" },
  { conector: "Azure DevOps: revogar PATs", metodo: "POST", url: "https://vssps.dev.azure.com/org/_apis/tokenadmin/revocations?api-version=7.1-preview.1", corpo: [{ authorizationId: "a" }] },
  { conector: "Azure DevOps: criar grupo", metodo: "POST", url: "https://vssps.dev.azure.com/org/_apis/graph/groups?api-version=7.1-preview.1", corpo: { displayName: "x" } },
];

describe("gate da Fase 0: nenhuma escrita chega à rede", () => {
  for (const tentativa of TENTATIVAS_DE_ESCRITA) {
    it(`bloqueia ${tentativa.conector}`, async () => {
      const fetchReal = vi.fn<typeof fetch>();
      const fetchSeguro = criarFetchSomenteLeitura(fetchReal);
      const init: RequestInit = { method: tentativa.metodo };
      if (tentativa.corpo !== undefined) init.body = JSON.stringify(tentativa.corpo);

      await expect(fetchSeguro(tentativa.url, init)).rejects.toBeInstanceOf(ErroRequisicaoBloqueada);
      expect(fetchReal).not.toHaveBeenCalled();
    });
  }
});

describe("cliente HTTP somente leitura", () => {
  it("encaminha leitura permitida sem seguir redirecionamento", async () => {
    const fetchReal = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200 }));
    const fetchSeguro = criarFetchSomenteLeitura(fetchReal);

    const resposta = await fetchSeguro("https://graph.microsoft.com/v1.0/users");

    expect(resposta.status).toBe(200);
    expect(fetchReal).toHaveBeenCalledOnce();
    expect(fetchReal.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });

  it("recusa resposta de redirecionamento", async () => {
    const fetchReal = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 302, headers: { location: "https://evil.example" } }));
    const fetchSeguro = criarFetchSomenteLeitura(fetchReal);

    await expect(fetchSeguro("https://graph.microsoft.com/v1.0/me")).rejects.toBeInstanceOf(ErroRequisicaoBloqueada);
  });

  it("recusa cabeçalho de override de método", async () => {
    const fetchReal = vi.fn<typeof fetch>();
    const fetchSeguro = criarFetchSomenteLeitura(fetchReal);
    await expect(
      fetchSeguro("https://graph.microsoft.com/v1.0/users/abc", { headers: { "X-HTTP-Method-Override": "DELETE" } }),
    ).rejects.toBeInstanceOf(ErroRequisicaoBloqueada);
    expect(fetchReal).not.toHaveBeenCalled();
  });

  it("aceita os cabeçalhos padrão do SDK do Microsoft Graph", async () => {
    const fetchReal = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200 }));
    const fetchSeguro = criarFetchSomenteLeitura(fetchReal);
    await fetchSeguro("https://graph.microsoft.com/v1.0/users", {
      headers: { SdkVersion: "graph-js/3.0.7", "client-request-id": "abc", Authorization: "Bearer x" },
    });
    expect(fetchReal).toHaveBeenCalledOnce();
  });

  it("envia o corpo validado, não o original", async () => {
    const fetchReal = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200 }));
    const fetchSeguro = criarFetchSomenteLeitura(fetchReal);
    await fetchSeguro("https://graph.microsoft.com/v1.0/$batch", {
      method: "post",
      body: '{"requests":[{"id":"1","method":"get","url":"/users"}]}',
      headers: { "Content-Type": "application/json" },
    });
    expect(fetchReal.mock.calls[0]?.[1]?.body).toBe('{"requests":[{"id":"1","method":"GET","url":"/users"}]}');
  });

  it("recusa objeto Request pronto, cujo corpo não dá para inspecionar", async () => {
    const fetchSeguro = criarFetchSomenteLeitura(vi.fn<typeof fetch>());
    await expect(fetchSeguro(new Request("https://graph.microsoft.com/v1.0/users"))).rejects.toBeInstanceOf(
      ErroRequisicaoBloqueada,
    );
  });

  it("recusa corpo em formato que não dá para inspecionar", async () => {
    const fetchSeguro = criarFetchSomenteLeitura(vi.fn<typeof fetch>());
    await expect(
      fetchSeguro("https://graph.microsoft.com/v1.0/$batch", { method: "POST", body: new Blob(["{}"]) }),
    ).rejects.toBeInstanceOf(ErroRequisicaoBloqueada);
  });
});
