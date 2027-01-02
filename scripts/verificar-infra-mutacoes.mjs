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
  ["token do Jira entregue ao coletor como valor, fora do Key Vault", (t) => {
    const c = recursoDe(t, "coletor").properties.template.containers[0];
    c.env = String(c.env).replace(/^\[concat\(/, "[concat(createArray(createObject('name', 'GW_ALERTA_X', 'value', parameters('alertaJiraToken'))), ");
  }],
  ["senha SMTP entregue ao coletor como texto no template", (t) => {
    const c = recursoDe(t, "coletor").properties.template.containers[0];
    c.env = String(c.env).replace(/^\[concat\(/, "[concat(createArray(createObject('name', 'GW_ALERTA_EMAIL_SMTP_SENHA', 'value', 'senha-em-texto')), ");
  }],
  ["segredo do coletor com valor no template em vez de keyVaultUrl", (t) => {
    const copia = recursoDe(t, "coletor").properties.configuration.copy.find((c) => c.name === "secrets");
    copia.input = { name: copia.input.name, value: "[parameters('alertaJiraToken')]" };
  }],
  ["segredo literal a mais no Container App do coletor", (t) => {
    recursoDe(t, "coletor").properties.configuration.secrets = [{ name: "jira-x", value: "[parameters('alertaJiraToken')]" }];
  }],
  ["nome de variável de credencial montado por format()", (t) => {
    const c = recursoDe(t, "coletor").properties.template.containers[0];
    c.env = String(c.env).replace(/^\[concat\(/, "[concat(createArray(createObject('name', format('GW_ALERTA_JIRA_{0}', 'TOKEN'), 'value', 'literal')), ");
  }],
  ["credencial com value antes de name", (t) => {
    const c = recursoDe(t, "coletor").properties.template.containers[0];
    c.env = String(c.env).replace(/^\[concat\(/, "[concat(createArray(createObject('value', 'x', 'name', 'GW_ALERTA_JIRA_TOKEN')), ");
  }],
  ["URL do webhook (com token) literal no ambiente do coletor", (t) => {
    const c = recursoDe(t, "coletor").properties.template.containers[0];
    c.env = String(c.env).replace(/^\[concat\(/, "[concat(createArray(createObject('name', 'GW_ALERTA_WEBHOOK_URL', 'value', 'https://hooks.exemplo/abc')), ");
  }],
  ["web recebe a senha do ServiceNow", (t) => {
    recursoDe(t, "web").properties.template.containers[0].env = [{ name: "X", value: "[parameters('alertaServiceNowSenha')]" }];
  }],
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
    t.variables.segredosColetor = "[concat(createArray('database-url-coletor'), createArray('nextauth-secret'))]";
  }],
  ["web recebe a URL do webhook de alertas", (t) => {
    const m = moduloSegredos(t);
    m.variables.segredosWeb = [...m.variables.segredosWeb, "gw-alerta-webhook-url"];
  }],
  ["coletor recebe segredo fora da allowlist ao lado do webhook", (t) => {
    t.variables.segredosColetor = "[concat(createArray('database-url-coletor'), if(variables('comAlerta'), createArray('gw-alerta-webhook-url', 'totp-encryption-key'), createArray()))]";
  }],
  ["chave do Google vai para o coletor mesmo com federação", (t) => {
    t.variables.segredosColetor = "[concat(createArray('database-url-coletor'), createArray('gw-google-sa-email', 'gw-google-sa-key-pem'))]";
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
  ["web usa o client ID da identidade do coletor (para ler ou gravar como ele)", (t) => {
    recursoDe(t, "web").properties.template.containers[0].env = [{ name: "GW_AZURE_CLIENT_ID", value: "[reference('identidadeColetor').clientId]" }];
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
  // ─── Regra 9: conexão de banco por processo (issue #52) ───
  ["coletor volta a receber a database-url da web (template)", (t) => {
    t.variables.segredosColetor = "[concat(createArray('database-url-coletor', 'database-url'))]";
  }],
  ["módulo de segredos dá a database-url da web ao coletor", (t) => {
    const m = moduloSegredos(t);
    m.variables.segredosColetor = String(m.variables.segredosColetor).replace("createArray('database-url-coletor')", "createArray('database-url')");
  }],
  ["web ganha acesso à database-url-coletor", (t) => {
    const m = moduloSegredos(t);
    m.variables.segredosWeb = [...m.variables.segredosWeb, "database-url-coletor"];
  }],
  ["DATABASE_URL do coletor passa a vir da database-url da web", (t) => {
    t.variables.variavelDoSegredo = { ...t.variables.variavelDoSegredo, "database-url": "DATABASE_URL" };
    delete t.variables.variavelDoSegredo["database-url-coletor"];
    t.variables.segredosColetor = String(t.variables.segredosColetor).replace("createArray('database-url-coletor')", "createArray('database-url')");
  }],
  ["database-url-coletor monta a role da web", (t) => {
    const m = moduloSegredos(t);
    const segredo = lista(m.resources).find((r) => String(r.name).includes("'database-url-coletor'"));
    segredo.properties.value = String(segredo.properties.value).replace("governorweb_coletor:", "governorweb_app:");
  }],
  ["coletor alcança a database-url da web por nome montado com concat", (t) => {
    const m = moduloSegredos(t);
    const r = lista(m.resources).find((x) => String(x.type).toLowerCase() === "microsoft.authorization/roleassignments" && String(x.properties.principalId).includes("coletorPrincipalId"));
    r.scope = "[resourceId('Microsoft.KeyVault/vaults/secrets', parameters('cofreNome'), concat('database-', 'url'))]";
  }],
  ["web alcança a database-url-coletor por nome montado com concat", (t) => {
    const m = moduloSegredos(t);
    const r = lista(m.resources).find((x) => String(x.type).toLowerCase() === "microsoft.authorization/roleassignments" && String(x.properties.principalId).includes("webPrincipalId"));
    r.scope = "[resourceId('Microsoft.KeyVault/vaults/secrets', parameters('cofreNome'), concat('database-url', '-coletor'))]";
  }],
  ["web alcança a database-url-coletor por item montado com format na lista", (t) => {
    const m = moduloSegredos(t);
    m.variables.segredosWeb = [...m.variables.segredosWeb, "[format('database-url-{0}', 'coletor')]"];
  }],
  ["coletor alcança a database-url da web por concat de literais na lista", (t) => {
    t.variables.segredosColetor = "[concat(createArray('database-url-coletor'), createArray(concat('database-', 'url')))]";
  }],
  ["web alcança a chave do tenant por item montado com format na lista", (t) => {
    const m = moduloSegredos(t);
    m.variables.segredosWeb = [...m.variables.segredosWeb, "[format('g{0}-ms-key-pem', 'w')]"];
  }],
  ["coletor alcança a database-url da web por union com parâmetro de valor padrão", (t) => {
    const m = moduloSegredos(t);
    m.parameters.extras = { type: "array", defaultValue: ["database-url"] };
    m.variables.segredosColetor = `[union(${String(m.variables.segredosColetor).slice(1, -1)}, parameters('extras'))]`;
  }],
  ["web alcança segredos do coletor por union com parâmetro de valor padrão", (t) => {
    const m = moduloSegredos(t);
    m.parameters.extrasWeb = { type: "array", defaultValue: ["database-url-coletor", "gw-ms-key-pem"] };
    m.variables.segredosWeb = "[union(createArray('database-url', 'nextauth-secret', 'totp-encryption-key', 'entra-client-id', 'entra-tenant-id', 'entra-client-secret'), parameters('extrasWeb'))]";
  }],
  ["database-url da web com a role do coletor e a da web escondida no fim da URL", (t) => {
    const m = moduloSegredos(t);
    const segredo = lista(m.resources).find((r) => /'database-url'\)\]$/.test(String(r.name)));
    segredo.properties.value = String(segredo.properties.value).replace("governorweb_app:", "governorweb_coletor:").replace("sslmode=require", "sslmode=require&application_name=postgresql://governorweb_app:x");
  }],
  ["segundo GW_ANCORA_BLOB_URL na web, por variável no concat do env", (t) => {
    const c = recursoDe(t, "web").properties.template.containers[0];
    t.variables.envTestemunha = [{ name: "GW_ANCORA_BLOB_URL", value: "https://x.blob.core.windows.net/c" }];
    c.env = `[concat(${String(c.env).slice(1, -1)}, variables('envTestemunha'))]`;
  }],
  ["web passa a ler a conexão do coletor", (t) => {
    recursoDe(t, "web").properties.template.containers[0].env = [{ name: "DATABASE_URL", secretRef: "database-url-coletor" }];
  }],
  // ─── Testemunha da âncora na web (issue #52) ───
  ["web ganha gravação no container da âncora", (t) => {
    const r = lista(moduloAncora(t).resources).find((x) => String(x.type).toLowerCase() === "microsoft.authorization/roleassignments" && String(x.properties.principalId).includes("webPrincipalId"));
    r.properties.roleDefinitionId = "[subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')]";
  }],
  ["leitura de testemunha vai para o coletor no lugar da web", (t) => {
    recursoDe(t, "ancora").properties.parameters.webPrincipalId = { value: "[reference('identidadeColetor').principalId]" };
  }],
  ["testemunha da web ligada antes de o coletor gravar no Blob", (t) => {
    const c = recursoDe(t, "web").properties.template.containers[0];
    c.env = String(c.env).replace("and(variables('comColetor'), parameters('ancoraBlobAtiva'))", "variables('comColetor')");
  }],
  ["ancoraBlobAtiva citada fora da condição da URL da testemunha", (t) => {
    const c = recursoDe(t, "web").properties.template.containers[0];
    c.env = String(c.env).replace("if(and(variables('comColetor'), parameters('ancoraBlobAtiva')), createArray(", "if(variables('comColetor'), createArray(createObject('name', 'GW_X', 'value', string(parameters('ancoraBlobAtiva'))), ");
  }],
  ["web recebe os destinos de gravação da âncora", (t) => {
    recursoDe(t, "web").properties.template.containers[0].env = [{ name: "GW_ANCORA_DESTINOS", value: "log,blob" }];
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
