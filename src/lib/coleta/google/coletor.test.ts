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

  it("lê a Policy API só com GET, guarda só os tipos conhecidos e só valores escalares", async () => {
    const { fetchFalso, chamadas } = criarFetchFalso({
      ...rotasGoogle,
      "GET cloudidentity.googleapis.com/v1/policies": {
        corpo: {
          policies: [
            { type: "ADMIN", policyQuery: { orgUnit: "orgUnits/raiz-ficticia" }, setting: { type: "settings/security.password", value: { minimumLength: 8, aninhado: { x: 1 }, lista: [1], "chave estranha": true, texto: "a".repeat(500) } } },
            { type: "ADMIN", policyQuery: { orgUnit: "orgUnits/<script>" }, setting: { type: "settings/security.less_secure_apps", value: { allowLessSecureApps: true } } },
            { type: "ADMIN", policyQuery: { orgUnit: "orgUnits/raiz-ficticia" }, setting: { type: "settings/gmail.mail_delegation", value: { enableMailDelegation: true } } },
          ],
        },
      },
    });
    const cliente = criarClienteGoogle({ token: async () => "t", fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
    const politicas = criarClienteGoogle({ token: async () => "t2", fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {}, base: "https://cloudidentity.googleapis.com" });
    const s = await coletarGoogle(cliente, { eventosDesde: new Date(AGORA.getTime() - 86_400_000), clientePoliticas: () => politicas });
    expect(chamadas.filter((c) => c.url.startsWith("https://cloudidentity.googleapis.com/")).every((c) => c.metodo === "GET")).toBe(true);
    expect(s.configuracao).toEqual({
      fonte: "GOOGLE",
      politicas: [
        { tipo: "security.password", unidade: "orgUnits/raiz-ficticia", grupo: null, sistema: false, valor: { minimumLength: 8, texto: "a".repeat(100) } },
        { tipo: "security.less_secure_apps", unidade: null, grupo: null, sistema: false, valor: { allowLessSecureApps: true } },
      ],
    });
  });

  it("sem escopo da Policy API (ou admin que não é super admin): avisa, segue e marca o retrato como não lido", async () => {
    const { fetchFalso } = criarFetchFalso(rotasGoogle);
    const cliente = criarClienteGoogle({ token: async () => "t", fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
    const semToken = criarClienteGoogle({ token: async () => { const e = new Error("unauthorized_client"); e.name = "ErroToken"; throw e; }, fetchImpl: criarFetchSomenteLeitura(fetchFalso), esperar: async () => {} });
    const s = await coletarGoogle(cliente, { eventosDesde: new Date(AGORA.getTime() - 86_400_000), clientePoliticas: () => semToken });
    expect(s.contas.length).toBeGreaterThan(0);
    expect(s.configuracao).toEqual({ fonte: "GOOGLE", politicas: null });
    expect(s.avisos.join(" ")).toContain("Policy API");

    const { fetchFalso: f403 } = criarFetchFalso({ ...rotasGoogle, "GET cloudidentity.googleapis.com/v1/policies": { status: 403, corpo: { error: { code: 403, status: "PERMISSION_DENIED" } } } });
    const negado = criarClienteGoogle({ token: async () => "t", fetchImpl: criarFetchSomenteLeitura(f403), esperar: async () => {}, base: "https://cloudidentity.googleapis.com" });
    const s2 = await coletarGoogle(cliente, { eventosDesde: new Date(AGORA.getTime() - 86_400_000), clientePoliticas: () => negado });
    expect(s2.configuracao).toEqual({ fonte: "GOOGLE", politicas: null });
    expect(s2.avisos.join(" ")).toContain("super administrador");
  });
});
