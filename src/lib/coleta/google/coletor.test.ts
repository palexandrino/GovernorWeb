import { describe, expect, it } from "vitest";
import { coletarGoogle, criarClienteGoogle } from "./coletor";
import { criarFetchSomenteLeitura } from "../http-somente-leitura";
import { AGORA, criarFetchFalso, rotasGoogle } from "@/test/graph-falso";

describe("conector Google Workspace", () => {
  it("só faz GET na Admin SDK e normaliza usuários, 2SV, roles, grupos e logins", async () => {
    const { fetchFalso, chamadas } = criarFetchFalso(rotasGoogle);
    const cliente = criarClienteGoogle({ token: async () => "t", fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
    const s = await coletarGoogle(cliente, { eventosDesde: new Date(AGORA.getTime() - 86_400_000) });

    expect(chamadas.every((c) => c.metodo === "GET" && c.url.startsWith("https://admin.googleapis.com/"))).toBe(true);
    expect(s.contas.find((c) => c.idExterno === "g-elisa")).toMatchObject({ mfaRegistrado: false, mfaResistentePhishing: null, habilitada: true });
    expect(s.papeis).toContainEqual(expect.objectContaining({ contaIdExterno: "g-elisa", privilegiado: true }));
    expect(s.grupos[0]?.membros).toEqual(["g-ana", "g-diego"]);
    expect(s.eventos[0]).toMatchObject({ fonte: "GOOGLE_LOGIN", resultado: "SUCESSO", atorIdExterno: "g-diego", classeUid: 3002 });
    expect(s.licencas).toEqual([]);
  });

  it("coleta devices móveis e ChromeOS com token separado, e só avisa se a delegação não autorizou", async () => {
    const { fetchFalso } = criarFetchFalso(rotasGoogle);
    const cliente = criarClienteGoogle({ token: async () => "t", fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
    const s = await coletarGoogle(cliente, { eventosDesde: new Date(AGORA.getTime() - 86_400_000), clienteDispositivos: () => cliente });
    expect(s.dispositivos?.map((d) => d.origem).sort()).toEqual(["GOOGLE_CHROMEOS", "GOOGLE_MOVEL"]);
    expect(s.dispositivos?.find((d) => d.origem === "GOOGLE_MOVEL")?.contas).toEqual(["ana.souza@empresa-demo.com.br"]);

    const negado = criarClienteGoogle({ token: async () => { const e = new Error("sem escopo"); e.name = "ErroToken"; throw e; }, fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
    const s2 = await coletarGoogle(cliente, { eventosDesde: new Date(AGORA.getTime() - 86_400_000), clienteDispositivos: () => negado });
    expect(s2.contas.length).toBeGreaterThan(0);
    expect(s2.avisos.join(" ")).toContain("devices do Google");
    expect(s2.dispositivos).toBeUndefined();
  });
});

