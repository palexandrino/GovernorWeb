#!/usr/bin/env node
// Teste do próprio verificador: aplica violações conhecidas ao template compilado de verdade e
// exige que cada uma seja apontada (e que o template original passe).
//
// Uso: node scripts/verificar-infra-mutacoes.mjs <containerapps.json>
import { readFileSync } from "node:fs";
import { verificarTemplate } from "./verificar-infra.mjs";

// Caminho vem da linha de comando do CI (template compilado), não de entrada de usuário.
// eslint-disable-next-line security/detect-non-literal-fs-filename
const original = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8"));
const clonar = () => structuredClone(original);
// eslint-disable-next-line security/detect-object-injection -- nomes fixos deste teste
const recursoDe = (t, nome) => t.resources[nome];
const moduloSegredos = (t) => recursoDe(t, "gravacaoSegredos").properties.template;
const moduloBase = (t) => recursoDe(t, "base").properties.template;
const lista = (rs) => (Array.isArray(rs) ? rs : Object.values(rs));

const MUTACOES = [
  ["web ganha um segredo do coletor por concat na lista de acesso", (t) => {
    const m = moduloSegredos(t);
    m.variables.segredosWeb = `[concat(${JSON.stringify(m.variables.segredosWeb).replace(/"/g, "'")}, createArray('gw-ms-key-pem'))]`;
  }],
  ["web recebe a chave do coletor como variável de ambiente", (t) => {
    recursoDe(t, "web").properties.template.containers[0].env = [{ name: "GW_MS_KEY_PEM", value: "[parameters('msKeyPem')]" }];
  }],
  ["web passa a usar também a identidade do coletor", (t) => {
    const ids = recursoDe(t, "web").identity.userAssignedIdentities;
    ids["[resourceId('Microsoft.ManagedIdentity/userAssignedIdentities', format('{0}-coletor-id', parameters('prefixo')))]"] = {};
  }],
  ["Secrets Officer no cofre inteiro", (t) => {
    const m = moduloSegredos(t);
    const lista_ = Array.isArray(m.resources) ? m.resources : null;
    const nova = {
      type: "Microsoft.Authorization/roleAssignments", apiVersion: "2022-04-01", name: "x",
      scope: "[resourceId('Microsoft.KeyVault/vaults', parameters('cofreNome'))]",
      properties: { principalId: "[parameters('webPrincipalId')]", roleDefinitionId: "[subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7')]" },
    };
    if (lista_) lista_.push(nova); else m.resources.extra = nova;
  }],
  ["Owner no resource group para a web", (t) => {
    t.resources.ownerRg = { type: "Microsoft.Authorization/roleAssignments", apiVersion: "2022-04-01", name: "y", properties: { principalId: "[reference('identidade').principalId]", roleDefinitionId: "[subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '8e3af657-a8ff-443c-a75c-2fe8c4bcb635')]" } };
  }],
  ["coletor ganha ingress", (t) => {
    recursoDe(t, "coletor").properties.configuration.ingress = { external: false, targetPort: 8080 };
  }],
  ["coletor some do template", (t) => {
    delete t.resources.coletor;
  }],
  ["coletor recebe segredo do login do painel", (t) => {
    t.variables.segredosColetor = "[concat(createArray('database-url'), createArray('nextauth-secret'))]";
  }],
  ["chave do Google vai para o coletor mesmo com federação", (t) => {
    t.variables.segredosColetor = "[concat(createArray('database-url'), createArray('gw-google-sa-email', 'gw-google-sa-key-pem'))]";
  }],
  ["Key Vault volta para access policies", (t) => {
    const cofre = lista(moduloBase(t).resources).find((r) => String(r.type).toLowerCase() === "microsoft.keyvault/vaults");
    cofre.properties.enableRbacAuthorization = false;
    cofre.properties.accessPolicies = [{ tenantId: "t", objectId: "o", permissions: { secrets: ["get"] } }];
  }],
];

const falhasOriginal = verificarTemplate(original, "original");
let erros = falhasOriginal.length ? [`o template original deveria passar: ${falhasOriginal.join("; ")}`] : [];
for (const [nome, aplicar] of MUTACOES) {
  const t = clonar();
  aplicar(t);
  if (verificarTemplate(t, nome).length === 0) erros.push(`mutação não detectada: ${nome}`);
}
if (erros.length) {
  console.error(erros.map((e) => `✗ ${e}`).join("\n"));
  process.exit(1);
}
console.log(`✓ verificador: original aprovado e ${MUTACOES.length} mutações detectadas`);
