import { afterEach, describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { credencialGoogle } from "./credenciais";

const VARS = ["GW_GOOGLE_SA_EMAIL", "GW_GOOGLE_SA_KEY_PEM", "GW_GOOGLE_WIF_AUDIENCE", "GW_GOOGLE_WIF_RECURSO_ENTRA", "GW_AZURE_CLIENT_ID"] as const;
const AUDIENCIA = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/governorweb/providers/azure-coletor";
const chave = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

function definir(v: Partial<Record<(typeof VARS)[number], string>>) {
  // eslint-disable-next-line security/detect-object-injection -- nomes fixos da lista VARS
  for (const n of VARS) delete process.env[n];
  Object.assign(process.env, v);
}
afterEach(() => definir({}));

describe("credencial do Google: federação ou chave", () => {
  it("com a audiência do pool, usa federação e ignora uma chave esquecida no ambiente", () => {
    definir({ GW_GOOGLE_SA_EMAIL: "gw@projeto.iam.gserviceaccount.com", GW_GOOGLE_SA_KEY_PEM: chave, GW_GOOGLE_WIF_AUDIENCE: AUDIENCIA, GW_GOOGLE_WIF_RECURSO_ENTRA: "api://governorweb-google", GW_AZURE_CLIENT_ID: "11111111-2222-3333-4444-555555555555" });
    const c = credencialGoogle();
    expect(c.modo).toBe("federada");
    expect(c).not.toHaveProperty("chavePrivada");
  });

  it("sem federação, cai para a chave (uso local)", () => {
    definir({ GW_GOOGLE_SA_EMAIL: "gw@projeto.iam.gserviceaccount.com", GW_GOOGLE_SA_KEY_PEM: chave });
    expect(credencialGoogle().modo).toBe("chave");
  });

  it("recusa audiência, recurso ou client ID fora do formato", () => {
    const base = { GW_GOOGLE_SA_EMAIL: "gw@projeto.iam.gserviceaccount.com", GW_GOOGLE_WIF_RECURSO_ENTRA: "api://governorweb-google" };
    for (const audiencia of ["https://iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/p/providers/x", "//evil.example/projects/1", `${AUDIENCIA}/extra`]) {
      definir({ ...base, GW_GOOGLE_WIF_AUDIENCE: audiencia });
      expect(() => credencialGoogle()).toThrow(/WIF_AUDIENCE/);
    }
    definir({ ...base, GW_GOOGLE_WIF_AUDIENCE: AUDIENCIA, GW_GOOGLE_WIF_RECURSO_ENTRA: "http://inseguro" });
    expect(() => credencialGoogle()).toThrow(/RECURSO_ENTRA/);
    definir({ ...base, GW_GOOGLE_WIF_AUDIENCE: AUDIENCIA, GW_AZURE_CLIENT_ID: "nao-guid" });
    expect(() => credencialGoogle()).toThrow(/GUID/);
  });

  it("sem federação nem chave, explica as duas opções", () => {
    definir({ GW_GOOGLE_SA_EMAIL: "gw@projeto.iam.gserviceaccount.com" });
    expect(() => credencialGoogle()).toThrow(/WIF_AUDIENCE.*KEY_PEM/);
  });
});
