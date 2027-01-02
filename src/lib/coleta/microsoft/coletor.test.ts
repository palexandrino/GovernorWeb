import { describe, expect, it } from "vitest";
import { criarClienteGraph } from "./graph";
import { coletarMicrosoft } from "./coletor";
import { criarFetchSomenteLeitura } from "../http-somente-leitura";
import { AGORA, criarFetchFalso, GA, rotasMicrosoft } from "@/test/graph-falso";

async function coletar(tenantId?: string) {
  const { fetchFalso, chamadas } = criarFetchFalso(rotasMicrosoft);
  // Passa pela política somente leitura de verdade: toda chamada do conector precisa ser permitida.
  const graph = criarClienteGraph({ token: async () => "token-ficticio", fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
  const snapshot = await coletarMicrosoft(graph, { eventosDesde: new Date(AGORA.getTime() - 7 * 86_400_000), tenantId });
  return { snapshot, chamadas };
}

describe("conector Microsoft", () => {
  it("só faz GET no Graph", async () => {
    const { chamadas } = await coletar();
    expect(chamadas.length).toBeGreaterThan(5);
    expect(chamadas.every((c) => c.metodo === "GET" && c.url.startsWith("https://graph.microsoft.com/"))).toBe(true);
  });

  it("normaliza usuários, convidados, MFA e licenças", async () => {
    const { snapshot } = await coletar();
    const ana = snapshot.contas.find((c) => c.idExterno === "u-ana");
    expect(ana).toMatchObject({ tipo: "USUARIO", habilitada: true, matricula: "1001", mfaRegistrado: true, mfaResistentePhishing: true, email: "ana.souza@empresa-demo.com.br" });
    expect(snapshot.contas.find((c) => c.idExterno === "u-bruno")?.mfaRegistrado).toBe(false);
    expect(snapshot.contas.find((c) => c.idExterno === "u-guest")).toMatchObject({ tipo: "CONVIDADO", email: "parceiro@externo.test" });
    // Sem registro no relatório de MFA = desconhecido, não "sem MFA".
    expect(snapshot.contas.find((c) => c.idExterno === "u-diego")?.mfaRegistrado).toBeNull();
    expect(snapshot.licencas).toContainEqual({ contaIdExterno: "u-ana", skuId: "sku-e5", skuNome: "SPE_E5" });
  });

  it("marca Global Admin como privilegiado e segue sem PIM, com aviso", async () => {
    const { snapshot } = await coletar();
    const globais = snapshot.papeis.filter((p) => p.papelIdExterno === GA);
    expect(globais.map((p) => p.contaIdExterno).sort()).toEqual(["u-ana", "u-bruno"]);
    expect(globais.every((p) => p.privilegiado && p.atribuicao === "ATIVA")).toBe(true);
    expect(snapshot.papeis.find((p) => p.contaIdExterno === "u-carla")?.privilegiado).toBe(false);
    expect(snapshot.avisos.some((a) => a.startsWith("roles elegíveis"))).toBe(true);
  });

  it("descarta membros de grupo fora do snapshot e converte logins e auditoria para OCSF", async () => {
    const { snapshot } = await coletar();
    expect(snapshot.grupos[0]?.membros).toEqual(["u-ana", "u-bruno"]);
    const falha = snapshot.eventos.find((e) => e.idExterno === "s2");
    expect(falha).toMatchObject({ classeUid: 3002, resultado: "FALHA", pais: "PT", fonte: "ENTRA_LOGIN", ip: "198.51.100.7" });
    expect(falha?.detalhes.codigoErro).toBe(50126);
    expect(snapshot.eventos.find((e) => e.idExterno === "a1")).toMatchObject({ classeUid: 3005, alvo: "bruno.lima@empresa-demo.com.br", fonte: "ENTRA_AUDITORIA" });
  });

  it("repete após throttling (429) e para de paginar fora do Graph", async () => {
    let tentativas = 0;
    const { fetchFalso } = criarFetchFalso({
      "GET graph.microsoft.com/v1.0/users": () => (++tentativas === 1 ? { status: 429 } : { corpo: { value: [{ id: "x" }], "@odata.nextLink": "https://evil.example/v1.0/users?page=2" } }),
    });
    const graph = criarClienteGraph({ token: async () => "t", fetchImpl: fetchFalso, esperar: async () => {} });
    const lista = await graph.listar<{ id: string }>("/v1.0/users", "usuários");
    expect(tentativas).toBe(2);
    expect(lista).toEqual([{ id: "x" }]);
  });

  it("coleta aplicativos só com metadados das credenciais, sem identidades gerenciadas", async () => {
    const { snapshot } = await coletar("11111111-2222-3333-4444-555555555555");
    const apps = snapshot.aplicativos ?? [];
    expect(apps.map((a) => a.idExterno).sort()).toEqual(["app-erp", "app-legado", "app-rh", "sp-saml"]);
    // Valor da chave pública nunca entra no snapshot (só metadados)
    expect(JSON.stringify(snapshot)).not.toContain("NAO-DEVE-SER-LIDO");
    const rh = apps.find((a) => a.idExterno === "app-rh");
    expect(rh?.credenciais.map((c) => c.tipo).sort()).toEqual(["CERTIFICADO", "SEGREDO"]);
    expect(apps.find((a) => a.idExterno === "app-erp")?.donos).toEqual(["ana.souza@empresa-demo.com.br"]);
    expect(apps.find((a) => a.idExterno === "sp-saml")).toMatchObject({ tipo: "SERVICE_PRINCIPAL", doProprioTenant: false });
  });

  it("junta device do Entra com o do Intune e mantém o Intune sem par como registro próprio", async () => {
    const { snapshot } = await coletar();
    const devs = snapshot.dispositivos ?? [];
    const ana = devs.find((d) => d.idExterno === "d-ana");
    expect(ana).toMatchObject({ criptografado: false, conformidade: "CONFORME", contas: ["u-ana"] });
    expect(devs.find((d) => d.idExterno === "d-bruno")).toMatchObject({ conformidade: "NAO_CONFORME" });
    expect(devs.find((d) => d.idExterno === "intune:m-antigo")).toMatchObject({ origem: "INTUNE", gerenciado: true });
    expect(devs).toHaveLength(3);
  });

  it("tenant sem Intune (HTTP 400) não derruba a coleta e não informa criptografia", async () => {
    const rotas = { ...rotasMicrosoft, "GET graph.microsoft.com/v1.0/deviceManagement/managedDevices": { status: 400, corpo: { error: { code: "BadRequest" } } } };
    const { fetchFalso } = criarFetchFalso(rotas);
    const graph = criarClienteGraph({ token: async () => "t", fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
    const s = await coletarMicrosoft(graph, { eventosDesde: new Date(AGORA.getTime() - 86_400_000) });
    expect(s.contas.length).toBeGreaterThan(0);
    expect(s.origensDispositivoLidas).toEqual(["ENTRA"]);
    expect(s.dispositivos?.find((d) => d.idExterno === "d-ana")?.criptografado).toBeUndefined();
    expect(s.avisos.join(" ")).toContain("Intune");
  });

  it("lê a configuração do tenant (M7) e normaliza o acesso condicional sem identificar ninguém", async () => {
    const { snapshot, chamadas } = await coletar();
    expect(chamadas.some((c) => c.url.includes("/identity/conditionalAccess/policies"))).toBe(true);
    const c = snapshot.configuracao;
    expect(c?.fonte).toBe("MICROSOFT");
    if (c?.fonte !== "MICROSOFT") return;
    expect(c.padroesSeguranca).toBe(false);
    expect(c.acessoCondicional?.map((p) => p.nome).sort()).toEqual(["Bloquear autenticação legada", "Admins com chave (só relatório)", "MFA para todos"].sort());
    // Exclusões viram só contagem: nenhum ID de usuário ou grupo no retrato.
    expect(JSON.stringify(c.acessoCondicional)).not.toContain("conta-emergencia");
    expect(c.metodos).toContainEqual({ id: "Sms", habilitado: true });
    expect(c.dominios?.[0]).toMatchObject({ verificado: true, validadeSenhaDias: 90 });
  });

  it("sem Policy.Read.All (403) a parte fica nula com aviso, e o resto da configuração é lido", async () => {
    const negado = { status: 403, corpo: { error: { code: "Authorization_RequestDenied" } } };
    const rotas = { ...rotasMicrosoft, "GET graph.microsoft.com/v1.0/identity/conditionalAccess/policies": negado, "GET graph.microsoft.com/v1.0/domains": negado };
    const { fetchFalso } = criarFetchFalso(rotas);
    const graph = criarClienteGraph({ token: async () => "t", fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
    const s = await coletarMicrosoft(graph, { eventosDesde: new Date(AGORA.getTime() - 86_400_000) });
    expect(s.contas.length).toBeGreaterThan(0);
    const c = s.configuracao;
    if (c?.fonte !== "MICROSOFT") throw new Error("sem configuração");
    expect(c.acessoCondicional).toBeNull();
    expect(c.dominios).toBeNull();
    expect(c.metodos).not.toBeNull();
    expect(s.avisos.join(" ")).toMatch(/acesso condicional/);
  });
});
