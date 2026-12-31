import { afterEach, describe, expect, it } from "vitest";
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
    await obterTokenGoogle("admin@empresa-demo.com.br", { modo: "chave", emailServiceAccount: "gw@projeto.iam.gserviceaccount.com", chavePrivada: privateKey }, criarFetchSomenteLeitura(fetchFalso));
    const jwt = decodificar(new URLSearchParams(chamadas[0]?.corpo).get("assertion") ?? "");
    expect(jwt.cabecalho.alg).toBe("RS256");
    expect(jwt.corpo).toMatchObject({ sub: "admin@empresa-demo.com.br", iss: "gw@projeto.iam.gserviceaccount.com" });
    const escopos = String(jwt.corpo.scope).split(" ");
    expect(escopos).toEqual([...ESCOPOS_GOOGLE]);
    expect(escopos.every((e) => e.endsWith(".readonly"))).toBe(true);
  });
});

describe("token do Google por federação, sem chave (#21)", () => {
  afterEach(() => {
    delete process.env.IDENTITY_ENDPOINT;
    delete process.env.IDENTITY_HEADER;
  });
  const SA = "gw@projeto.iam.gserviceaccount.com";
  const federada = {
    modo: "federada" as const,
    emailServiceAccount: SA,
    audienciaSts: "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/governorweb/providers/azure-coletor",
    recursoEntra: "api://governorweb-google",
    clientIdIdentidade: "11111111-2222-3333-4444-555555555555",
  };
  const rotasFederacao = {
    ...rotasGoogle,
    "POST sts.googleapis.com/v1/token": { corpo: { access_token: "token-federado", token_type: "Bearer", expires_in: 3600 } },
    [`POST iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${SA}:signJwt`]: { corpo: { keyId: "k", signedJwt: "jwt-assinado-pelo-google" } },
  };
  // Endpoint local de identidade (Container Apps), fora da allowlist de propósito: só a plataforma.
  const identidade = (urls: string[]) =>
    (async (url: string | URL, init?: RequestInit) => {
      urls.push(String(url));
      expect(new Headers(init?.headers).get("x-identity-header")).toBe("cabecalho-da-plataforma");
      return new Response(JSON.stringify({ access_token: "token-entra-da-identidade" }), { status: 200 });
    }) as typeof fetch;

  it("encadeia identidade gerenciada → STS → signJwt → token, sem chave e só com escopos de leitura", async () => {
    process.env.IDENTITY_ENDPOINT = "http://localhost:42356/msi/token";
    process.env.IDENTITY_HEADER = "cabecalho-da-plataforma";
    const urls: string[] = [];
    const { fetchFalso, chamadas } = criarFetchFalso(rotasFederacao);
    const token = await obterTokenGoogle("admin@empresa-demo.com.br", federada, criarFetchSomenteLeitura(fetchFalso), ESCOPOS_GOOGLE, { fetchIdentidade: identidade(urls) });
    expect(token.valor).toBe("token-ficticio-google");

    const pedidoIdentidade = new URL(urls[0] ?? "");
    expect(pedidoIdentidade.searchParams.get("resource")).toBe("api://governorweb-google");
    expect(pedidoIdentidade.searchParams.get("client_id")).toBe(federada.clientIdIdentidade);

    const [sts, sign, oauth] = chamadas;
    const formSts = new URLSearchParams(sts?.corpo);
    expect(formSts.get("subject_token")).toBe("token-entra-da-identidade");
    expect(formSts.get("audience")).toBe(federada.audienciaSts);
    const payload = JSON.parse(JSON.parse(sign?.corpo ?? "{}").payload) as Record<string, unknown>;
    expect(payload).toMatchObject({ iss: SA, sub: "admin@empresa-demo.com.br", aud: "https://oauth2.googleapis.com/token" });
    expect(String(payload.scope).split(" ").every((e) => e.endsWith(".readonly"))).toBe(true);
    expect(new URLSearchParams(oauth?.corpo).get("assertion")).toBe("jwt-assinado-pelo-google");
  });

  it("recusa IDENTITY_ENDPOINT que não seja o host local da plataforma", async () => {
    const { fetchFalso } = criarFetchFalso(rotasFederacao);
    process.env.IDENTITY_HEADER = "x";
    for (const endpoint of ["http://atacante.exemplo/msi/token", "http://localhost.atacante.exemplo/t", "http://localhost@atacante.exemplo/t", "https://localhost/t", "http://localhost./t"]) {
      process.env.IDENTITY_ENDPOINT = endpoint;
      await expect(obterTokenGoogle("admin@empresa-demo.com.br", federada, criarFetchSomenteLeitura(fetchFalso), ESCOPOS_GOOGLE, { fetchIdentidade: identidade([]) })).rejects.toThrow(/host local/);
    }
  });

  it("aceita o endpoint local em IPv6 e, sem IDENTITY_ENDPOINT, usa o IMDS da VM", async () => {
    const { fetchFalso } = criarFetchFalso(rotasFederacao);
    process.env.IDENTITY_ENDPOINT = "http://[::1]:42356/msi/token";
    process.env.IDENTITY_HEADER = "cabecalho-da-plataforma";
    const urls: string[] = [];
    await obterTokenGoogle("admin@empresa-demo.com.br", federada, criarFetchSomenteLeitura(fetchFalso), ESCOPOS_GOOGLE, { fetchIdentidade: identidade(urls) });
    expect(new URL(urls[0] ?? "").hostname).toBe("[::1]");

    delete process.env.IDENTITY_ENDPOINT;
    delete process.env.IDENTITY_HEADER;
    const imds: string[] = [];
    const fetchImds = (async (url: string | URL, init?: RequestInit) => {
      imds.push(String(url));
      expect(new Headers(init?.headers).get("metadata")).toBe("true");
      return new Response(JSON.stringify({ access_token: "t" }), { status: 200 });
    }) as typeof fetch;
    await obterTokenGoogle("admin@empresa-demo.com.br", federada, criarFetchSomenteLeitura(fetchFalso), ESCOPOS_GOOGLE, { fetchIdentidade: fetchImds });
    expect(new URL(imds[0] ?? "").host).toBe("169.254.169.254");
  });

  it("redirecionamento do endpoint de identidade vira erro (não é seguido)", async () => {
    const { fetchFalso } = criarFetchFalso(rotasFederacao);
    process.env.IDENTITY_ENDPOINT = "http://localhost:42356/msi/token";
    process.env.IDENTITY_HEADER = "cabecalho-da-plataforma";
    const redireciona = (async (_url: string | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, { status: 302, headers: { location: "http://atacante.exemplo" } });
    }) as typeof fetch;
    await expect(obterTokenGoogle("admin@empresa-demo.com.br", federada, criarFetchSomenteLeitura(fetchFalso), ESCOPOS_GOOGLE, { fetchIdentidade: redireciona })).rejects.toThrow(/identidade gerenciada/);
  });

  it("recusa e-mail de service account fora do formato antes de montar a URL", async () => {
    process.env.IDENTITY_ENDPOINT = "http://localhost:42356/msi/token";
    process.env.IDENTITY_HEADER = "cabecalho-da-plataforma";
    const { fetchFalso, chamadas } = criarFetchFalso(rotasFederacao);
    const ruim = { ...federada, emailServiceAccount: "gw@projeto.iam.gserviceaccount.com/../x@y" };
    await expect(obterTokenGoogle("admin@empresa-demo.com.br", ruim, criarFetchSomenteLeitura(fetchFalso), ESCOPOS_GOOGLE, { fetchIdentidade: identidade([]) })).rejects.toThrow(/formato/);
    expect(chamadas.some((c) => c.url.includes("signJwt"))).toBe(false);
  });

  it("sem permissão de signJwt na service account, explica o que falta", async () => {
    process.env.IDENTITY_ENDPOINT = "http://localhost:42356/msi/token";
    process.env.IDENTITY_HEADER = "cabecalho-da-plataforma";
    const { fetchFalso } = criarFetchFalso({ ...rotasFederacao, [`POST iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${SA}:signJwt`]: { status: 403, corpo: {} } });
    await expect(obterTokenGoogle("admin@empresa-demo.com.br", federada, criarFetchSomenteLeitura(fetchFalso), ESCOPOS_GOOGLE, { fetchIdentidade: identidade([]) })).rejects.toThrow(/signJwt/);
  });
});
