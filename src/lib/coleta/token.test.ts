import { describe, expect, it } from "vitest";
import { constants, createVerify, generateKeyPairSync } from "node:crypto";
import { ESCOPO_DEVOPS, obterTokenGraph } from "./microsoft/token";
import { obterTokenGoogle, ESCOPOS_GOOGLE } from "./google/token";
import { criarFetchSomenteLeitura } from "./http-somente-leitura";
import { criarFetchFalso, rotasGoogle, rotasMicrosoft, TENANT } from "@/test/graph-falso";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const CLIENTE = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

function decodificar(jwt: string) {
  const [cab, corpo, assinatura] = jwt.split(".");
  return {
    cabecalho: JSON.parse(Buffer.from(cab ?? "", "base64url").toString()) as Record<string, unknown>,
    corpo: JSON.parse(Buffer.from(corpo ?? "", "base64url").toString()) as Record<string, unknown>,
    entrada: `${cab}.${corpo}`,
    assinatura: Buffer.from(assinatura ?? "", "base64url"),
  };
}

describe("token por certificado (Microsoft)", () => {
  it("Azure DevOps usa o mesmo app e certificado, pedindo só o recurso do DevOps", async () => {
    const { fetchFalso, chamadas } = criarFetchFalso(rotasMicrosoft);
    await obterTokenGraph(TENANT, { clientId: CLIENTE, chavePrivada: privateKey, x5tS256: "impressao" }, criarFetchSomenteLeitura(fetchFalso), ESCOPO_DEVOPS);
    const form = new URLSearchParams(chamadas[0]?.corpo);
    expect(form.get("scope")).toBe("499b84ac-1321-427f-aa17-267ca6975798/.default");
    expect(form.get("client_secret")).toBeNull();
  });

  it("envia client assertion PS256 sem client secret e só ao endpoint do tenant", async () => {
    const { fetchFalso, chamadas } = criarFetchFalso(rotasMicrosoft);
    const token = await obterTokenGraph(TENANT, { clientId: CLIENTE, chavePrivada: privateKey, x5tS256: "impressao" }, criarFetchSomenteLeitura(fetchFalso));
    expect(token.valor).toBe("token-ficticio");

    const form = new URLSearchParams(chamadas[0]?.corpo);
    expect(form.get("client_secret")).toBeNull();
    expect(form.get("grant_type")).toBe("client_credentials");
    expect(form.get("scope")).toBe("https://graph.microsoft.com/.default");

    const jwt = decodificar(form.get("client_assertion") ?? "");
    expect(jwt.cabecalho).toMatchObject({ alg: "PS256", "x5t#S256": "impressao" });
    expect(jwt.corpo).toMatchObject({ iss: CLIENTE, sub: CLIENTE, aud: `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token` });
    expect((jwt.corpo.exp as number) - (jwt.corpo.iat as number)).toBeLessThanOrEqual(300);
    const ok = createVerify("RSA-SHA256").update(jwt.entrada).verify({ key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }, jwt.assinatura);
    expect(ok).toBe(true);
  });

  it("recusa tenant que não é GUID e traduz recusa do Entra sem repassar a resposta", async () => {
    const credencial = { clientId: CLIENTE, chavePrivada: privateKey, x5tS256: "x" };
    await expect(obterTokenGraph("common", credencial, fetch)).rejects.toThrow(/GUID/);
    const { fetchFalso } = criarFetchFalso({ [`POST login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`]: { status: 400, corpo: { error_codes: [700016], error_description: "detalhe interno" } } });
    await expect(obterTokenGraph(TENANT, credencial, fetchFalso)).rejects.toThrow(/consentimento/);
  });
});

describe("token por service account (Google)", () => {
  it("assina JWT RS256 com impersonação do admin e só escopos de leitura", async () => {
    const { fetchFalso, chamadas } = criarFetchFalso(rotasGoogle);
    await obterTokenGoogle("admin@empresa-demo.com.br", { emailServiceAccount: "gw@projeto.iam.gserviceaccount.com", chavePrivada: privateKey }, criarFetchSomenteLeitura(fetchFalso));
    const jwt = decodificar(new URLSearchParams(chamadas[0]?.corpo).get("assertion") ?? "");
    expect(jwt.cabecalho.alg).toBe("RS256");
    expect(jwt.corpo).toMatchObject({ sub: "admin@empresa-demo.com.br", iss: "gw@projeto.iam.gserviceaccount.com" });
    const escopos = String(jwt.corpo.scope).split(" ");
    expect(escopos).toEqual([...ESCOPOS_GOOGLE]);
    expect(escopos.every((e) => e.endsWith(".readonly"))).toBe(true);
  });
});
