#!/usr/bin/env node
// Verifica regras de segurança no ARM compilado do Bicep (rodado no CI depois do `az bicep build`).
//
// Uso: node scripts/verificar-infra.mjs <containerapps.json> [webapp.json]
//
// Regras (ameaça T30 em docs/threat-model.md):
//  1. Nenhum papel que dê acesso a dados do Key Vault (ou que permita se dar esse acesso) fora do
//     escopo de um segredo: nada no cofre inteiro, no resource group ou na assinatura.
//  2. Atribuição para a identidade da web nunca alcança um segredo do coletor (gw-*); atribuição para
//     a do coletor nunca alcança segredo do login do painel.
//  3. O recurso da web não referencia segredo do coletor nem os parâmetros seguros dele.
//  4. A web tem uma identidade só, e não é a do coletor.
//  5. Se o template tem coletor: ele existe, não tem ingress, usa só a identidade própria e não
//     referencia segredo do painel.
//  6. Key Vault em modo RBAC, sem access policies.
//  7. Com federação do Google, a chave da service account não chega ao coletor: toda lista de
//     segredos do coletor que cita gw-google-sa-key-pem precisa depender de googleWifAudience.
//
// As variáveis referenciadas por um recurso são expandidas antes da análise, então um
// concat() ou uma lista em variável não escondem um segredo da checagem.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Papéis de dados do Key Vault e papéis que podem se atribuir qualquer papel.
const PAPEIS_SENSIVEIS = new Map([
  ["4633458b-17de-408a-b874-0445c86b69e6", "Key Vault Secrets User"],
  ["b86a8fe4-44ce-4948-aee5-eccb2c155cd7", "Key Vault Secrets Officer"],
  ["00482a5a-887f-4fb3-b363-3b7fe8e74483", "Key Vault Administrator"],
  ["8b54135c-b56d-4d72-a534-26097cfdc8d8", "Key Vault Data Access Administrator"],
  ["14b46e9e-c2b7-41b4-b07b-48a6ebf60603", "Key Vault Crypto Officer"],
  ["a4417e6f-fecd-4de8-b567-7b0420556985", "Key Vault Certificates Officer"],
  ["21090545-7ca7-4776-b22c-e363652d74d2", "Key Vault Reader"],
  ["8e3af657-a8ff-443c-a75c-2fe8c4bcb635", "Owner"],
  ["18d7d88d-d35e-4fb5-a5c3-7773c20a72d9", "User Access Administrator"],
]);
const SEGREDOS_PAINEL = ["nextauth-secret", "totp-encryption-key", "entra-client-id", "entra-client-secret", "entra-tenant-id"];
const PARAMETROS_COLETOR = ["msCertPem", "msKeyPem", "googleSaKeyPem"];

/** Percorre recursos (lista ou objeto) inclusive dentro de módulos aninhados. */
function* recursos(template, caminho = "raiz") {
  const lista = Array.isArray(template.resources) ? template.resources.map((r, i) => [String(i), r]) : Object.entries(template.resources ?? {});
  for (const [nome, r] of lista) {
    yield { nome, caminho, r, template };
    const aninhado = r?.properties?.template;
    if (aninhado) yield* recursos(aninhado, `${caminho}/${nome}`);
  }
}

/** Texto do recurso com as variáveis referenciadas expandidas (recursivo, com limite). */
function expandido(r, template) {
  let texto = JSON.stringify(r);
  const vistas = new Set();
  for (let rodada = 0; rodada < 5; rodada++) {
    const nomes = [...texto.matchAll(/variables\('([A-Za-z0-9_]+)'\)/g)].map((m) => m[1]).filter((n) => !vistas.has(n));
    if (nomes.length === 0) break;
    for (const n of nomes) {
      vistas.add(n);
      const v = template.variables ? Object.getOwnPropertyDescriptor(template.variables, n)?.value : undefined;
      if (v !== undefined) texto += `\n${n}=${JSON.stringify(v)}`;
    }
  }
  return texto;
}

const tipo = (r) => String(r?.type ?? "").toLowerCase();
const temSegredoColetor = (texto) => /['"]gw-/i.test(texto);
const citaSegredoPainel = (texto) => SEGREDOS_PAINEL.filter((s) => texto.includes(`'${s}'`) || texto.includes(`"${s}"`));

export function verificarTemplate(t, rotulo = "template") {
  const falhas = [];
  const falhar = (msg) => falhas.push(`${rotulo}: ${msg}`);
  const todos = [...recursos(t)];

  for (const { nome, caminho, r, template } of todos) {
    const onde = `${caminho}/${nome}`;

    // 1 e 2. Atribuições de papel
    if (tipo(r) === "microsoft.authorization/roleassignments") {
      const texto = expandido(r, template);
      const papel = [...PAPEIS_SENSIVEIS].find(([guid]) => texto.toLowerCase().includes(guid));
      if (!papel) continue;
      const escopo = String(r.scope ?? "");
      if (!/Microsoft\.KeyVault\/vaults\/secrets/i.test(escopo)) falhar(`${onde}: ${papel[1]} fora do escopo de um segredo (${escopo || "escopo do deploy"})`);
      const principal = JSON.stringify(r.properties?.principalId ?? "");
      if (/webPrincipalId/.test(principal) && temSegredoColetor(texto)) falhar(`${onde}: a identidade da web alcança um segredo do coletor`);
      if (/coletorPrincipalId|identidadeColetor/i.test(principal)) for (const s of citaSegredoPainel(texto)) falhar(`${onde}: a identidade do coletor alcança ${s}`);
    }

    // 6. Key Vault
    if (tipo(r) === "microsoft.keyvault/vaults") {
      if (r.properties?.enableRbacAuthorization !== true) falhar(`${onde}: Key Vault sem enableRbacAuthorization`);
      if (Array.isArray(r.properties?.accessPolicies) && r.properties.accessPolicies.length) falhar(`${onde}: Key Vault com access policies`);
    }
  }

  // 3 e 4. Web
  const web = todos.find((x) => x.nome === "web" && /microsoft\.(app\/containerapps|web\/sites)/.test(tipo(x.r)));
  if (!web) falhar("recurso web não encontrado");
  else {
    const texto = expandido(web.r, web.template);
    if (temSegredoColetor(texto)) falhar("a web referencia um segredo do coletor (gw-*)");
    for (const p of PARAMETROS_COLETOR) if (texto.includes(`parameters('${p}')`)) falhar(`a web recebe o parâmetro ${p}`);
    const ids = Object.keys(web.r.identity?.userAssignedIdentities ?? {});
    if (ids.length !== 1) falhar(`a web tem ${ids.length} identidades (esperada uma)`);
    if (ids.some((i) => /coletor/i.test(i))) falhar("a web usa a identidade do coletor");
  }

  // 5. Coletor
  // Só o template de cima decide se há coletor (o módulo base tem uma referência condicional).
  const temColetorNoTemplate = todos.some((x) => x.caminho === "raiz" && x.nome === "identidadeColetor") || t.variables?.segredosColetor !== undefined;
  const coletor = todos.find((x) => x.nome === "coletor" && tipo(x.r) === "microsoft.app/containerapps");
  if (temColetorNoTemplate && !coletor) falhar("o template define o coletor, mas o recurso coletor não foi encontrado");
  if (coletor) {
    if (coletor.r.properties?.configuration?.ingress) falhar("o coletor tem ingress");
    const ids = Object.keys(coletor.r.identity?.userAssignedIdentities ?? {});
    if (ids.length !== 1 || !/coletor/i.test(ids[0] ?? "")) falhar("o coletor não usa só a identidade própria");
    for (const s of citaSegredoPainel(expandido(coletor.r, coletor.template))) falhar(`o coletor referencia ${s}`);
  }

  // 7. Chave do Google condicionada à ausência de federação (template de cima e módulo de segredos)
  const listas = [
    ["segredosColetor (template)", t.variables?.segredosColetor],
    ["segredosColetor (módulo)", todos.find((x) => x.nome === "gravacaoSegredos")?.r?.properties?.template?.variables?.segredosColetor],
  ];
  for (const [onde, valor] of listas) {
    const texto = JSON.stringify(valor ?? "");
    if (texto.includes("gw-google-sa-key-pem") && !/googleWifAudience|comGoogleChave/.test(texto)) falhar(`${onde}: chave do Google entregue ao coletor mesmo com federação`);
  }

  return falhas;
}

function principal() {
  const arquivos = process.argv.slice(2);
  if (arquivos.length === 0) {
    console.error("Uso: node scripts/verificar-infra.mjs <arquivo.json>...");
    process.exit(2);
  }
  // Caminhos vêm da linha de comando do CI (templates compilados), não de entrada de usuário.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const falhas = arquivos.flatMap((a) => verificarTemplate(JSON.parse(readFileSync(a, "utf8")), a));
  if (falhas.length) {
    console.error(falhas.map((f) => `✗ ${f}`).join("\n"));
    process.exit(1);
  }
  console.log(`✓ infra: ${arquivos.length} template(s) dentro das regras de acesso a segredos`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) principal();
