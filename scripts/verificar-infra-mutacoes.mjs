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
const moduloAncora = (t) => recursoDe(t, "ancora").properties.template;
const doTipo = (t, sufixo) => lista(moduloAncora(t).resources).find((r) => String(r.type).toLowerCase() === sufixo);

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
  ["conta da âncora volta a aceitar chave compartilhada", (t) => {
    doTipo(t, "microsoft.storage/storageaccounts").properties.allowSharedKeyAccess = true;
  }],
  ["conta da âncora com acesso público de rede", (t) => {
    doTipo(t, "microsoft.storage/storageaccounts").properties.publicNetworkAccess = "Enabled";
  }],
  ["container da âncora sem política de imutabilidade", (t) => {
    const m = moduloAncora(t);
    m.resources = lista(m.resources).filter((r) => !String(r.type).toLowerCase().endsWith("/immutabilitypolicies"));
  }],
  ["papel de dados do Blob na conta inteira", (t) => {
    doTipo(t, "microsoft.authorization/roleassignments").scope = "[resourceId('Microsoft.Storage/storageAccounts', variables('nomeConta'))]";
  }],
  ["web recebe a URL da âncora", (t) => {
    recursoDe(t, "web").properties.template.containers[0].env = [{ name: "GW_ANCORA_BLOB_URL", value: "x" }];
  }],
  ["papel da âncora trocado por Storage Blob Data Owner (só o roleDefinitionId)", (t) => {
    doTipo(t, "microsoft.authorization/roleassignments").properties.roleDefinitionId = "[subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b')]";
  }],
  ["identidade da web passada ao módulo da âncora como se fosse a do coletor", (t) => {
    recursoDe(t, "ancora").properties.parameters.coletorPrincipalId = { value: "[reference('identidade').principalId]" };
  }],
  ["Contributor genérico na conta da âncora", (t) => {
    const m = moduloAncora(t);
    m.resources.push({ type: "Microsoft.Authorization/roleAssignments", apiVersion: "2022-04-01", name: "z", scope: "[resourceId('Microsoft.Storage/storageAccounts', variables('nomeConta'))]", properties: { principalId: "[parameters('coletorPrincipalId')]", roleDefinitionId: "[subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b24988ac-6180-42a0-ab88-20f7382dd24c')]" } });
  }],
  ["retenção da âncora sem piso", (t) => {
    moduloAncora(t).parameters.retencaoDias.minValue = 1;
  }],
  ["política com append protegido", (t) => {
    doTipo(t, "microsoft.storage/storageaccounts/blobservices/containers/immutabilitypolicies").properties.allowProtectedAppendWrites = true;
  }],
  ["rede da conta da âncora liberada por padrão", (t) => {
    doTipo(t, "microsoft.storage/storageaccounts").properties.networkAcls.defaultAction = "Allow";
  }],
  ["sem trava contra exclusão", (t) => {
    const m = moduloAncora(t);
    m.resources = lista(m.resources).filter((r) => String(r.type).toLowerCase() !== "microsoft.authorization/locks");
  }],
  ["sem versionamento do Blob", (t) => {
    doTipo(t, "microsoft.storage/storageaccounts/blobservices").properties.isVersioningEnabled = false;
  }],
  ["replicação entre tenants ligada", (t) => {
    doTipo(t, "microsoft.storage/storageaccounts").properties.allowCrossTenantReplication = true;
  }],
  ["HTTP aceito na conta da âncora", (t) => {
    doTipo(t, "microsoft.storage/storageaccounts").properties.supportsHttpsTrafficOnly = false;
  }],
  ["sem alerta de batimento", (t) => {
    const m = moduloAncora(t);
    m.resources = lista(m.resources).filter((r) => String(r.type).toLowerCase() !== "microsoft.insights/scheduledqueryrules");
  }],
  ["sem diagnóstico do Blob", (t) => {
    const m = moduloAncora(t);
    m.resources = lista(m.resources).filter((r) => String(r.type).toLowerCase() !== "microsoft.insights/diagnosticsettings");
  }],
  ["alerta de batimento desligado", (t) => {
    lista(moduloAncora(t).resources).find((r) => String(r.type).toLowerCase() === "microsoft.insights/scheduledqueryrules").properties.enabled = false;
  }],
  ["sem alerta de divergência", (t) => {
    const m = moduloAncora(t);
    m.resources = lista(m.resources).filter((r) => !JSON.stringify(r.properties?.criteria ?? "").includes("cadeia de auditoria"));
  }],
  ["sem alerta do plano de controle", (t) => {
    const m = moduloAncora(t);
    m.resources = lista(m.resources).filter((r) => String(r.type).toLowerCase() !== "microsoft.insights/activitylogalerts");
  }],
  ["diagnóstico do Blob sem exclusão", (t) => {
    const d = doTipo(t, "microsoft.insights/diagnosticsettings");
    d.properties.logs = d.properties.logs.filter((l) => l.category !== "StorageDelete");
  }],
  ["identidade que só menciona identidadeColetor passada ao módulo", (t) => {
    recursoDe(t, "ancora").properties.parameters.coletorPrincipalId = { value: "[concat(reference('identidade').principalId, 'identidadeColetor')]" };
  }],
  ["coletor sem a URL da âncora", (t) => {
    recursoDe(t, "coletor").properties.template.containers[0].env = "[variables('envSegredosColetor')]";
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
