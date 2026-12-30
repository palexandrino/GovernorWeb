import { describe, expect, it } from "vitest";
import { criarClienteGraph } from "./graph";
import { coletarMicrosoft } from "./coletor";
import { criarFetchSomenteLeitura } from "../http-somente-leitura";
import { AGORA, criarFetchFalso, GA, rotasMicrosoft } from "@/test/graph-falso";

async function coletar() {
  const { fetchFalso, chamadas } = criarFetchFalso(rotasMicrosoft);
  // Passa pela política somente leitura de verdade: toda chamada do conector precisa ser permitida.
  const graph = criarClienteGraph({ token: async () => "token-ficticio", fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
  const snapshot = await coletarMicrosoft(graph, { eventosDesde: new Date(AGORA.getTime() - 7 * 86_400_000) });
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
});
