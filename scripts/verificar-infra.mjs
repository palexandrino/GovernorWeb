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
//  8. Âncora da auditoria (E1): conta sem chave compartilhada, sem acesso público (nem pela rede),
//     só HTTPS com TLS 1.2, sem replicação entre tenants e com imutabilidade por versão; serviço
//     Blob com versionamento e diagnóstico; container com política de imutabilidade (retenção mínima
//     de 30 dias, sem append protegido); trava contra exclusão; alerta de batimento; e só dois papéis
//     no armazenamento, ambos no container: Storage Blob Data Contributor para o coletor e Storage
//     Blob Data Reader para a web (testemunha, issue #52), conferidos pelo valor que o template de
//     cima passa ao módulo. A web recebe só a URL do container, nunca a configuração de gravação.
//  9. Banco por processo (issue #52): a database-url monta a role governorweb_app e a
//     database-url-coletor, a governorweb_coletor. A web nunca alcança nem referencia a conexão do
//     coletor; o coletor nunca alcança nem referencia a da web, e a DATABASE_URL dele vem da
//     database-url-coletor.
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
// Papéis de dados do Blob (e o Contributor/Owner de dados), que só podem existir no container da âncora.
const PAPEIS_BLOB = new Map([
  ["ba92f5b4-2d11-453d-a403-e96b0029c9fe", "Storage Blob Data Contributor"],
  ["b7e6dc6d-f1e8-4753-8033-0f276bb0955b", "Storage Blob Data Owner"],
  ["2a2b9908-6ea1-4ae2-8e65-a410df84e7d1", "Storage Blob Data Reader"],
  ["17d1049b-9a84-46fb-8f53-869881c3d3ab", "Storage Account Contributor"],
  ["b24988ac-6180-42a0-ab88-20f7382dd24c", "Contributor"],
]);
const PAPEL_ANCORA = "ba92f5b4-2d11-453d-a403-e96b0029c9fe";
const PAPEL_TESTEMUNHA = "2a2b9908-6ea1-4ae2-8e65-a410df84e7d1";

/** Expande variables('x') de uma expressão (um nível por rodada, até 5). */
function expandirExpressao(valor, template) {
  let texto = String(valor ?? "");
  for (let i = 0; i < 5; i++) {
    const novo = texto.replace(/variables\('([A-Za-z0-9_]+)'\)/g, (_, n) => {
      const v = template.variables ? Object.getOwnPropertyDescriptor(template.variables, n)?.value : undefined;
      return v === undefined ? `variables('${n}')` : `'${String(v)}'`;
    });
    if (novo === texto) break;
    texto = novo;
  }
  return texto.toLowerCase();
}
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
      // Variáveis de "for" do Bicep viram entradas de variables.copy no ARM.
      const copia = Array.isArray(template.variables?.copy) ? template.variables.copy.find((c) => c?.name === n) : undefined;
      const v = template.variables ? (Object.getOwnPropertyDescriptor(template.variables, n)?.value ?? copia) : undefined;
      if (v !== undefined) texto += `\n${n}=${JSON.stringify(v)}`;
    }
  }
  return texto;
}

const tipo = (r) => String(r?.type ?? "").toLowerCase();
// Nomes exatos (com aspas) para não confundir database-url com database-url-coletor.
const citaBancoWeb = (texto) => /['"]database-url['"]/.test(texto);
const citaBancoColetor = (texto) => /['"]database-url-coletor['"]/.test(texto);
// Nomes permitidos em cada lista de acesso a segredos (regra 9). Cada item precisa ser literal.
const NOMES_WEB = new Set(["database-url", "nextauth-secret", "totp-encryption-key", "entra-client-id", "entra-tenant-id", "entra-client-secret"]);
const NOMES_COLETOR = new Set(["database-url-coletor", "gw-ms-client-id", "gw-ms-cert-pem", "gw-ms-key-pem", "gw-google-sa-email", "gw-google-sa-key-pem", "gw-alerta-webhook-url", "gw-alerta-webhook-segredo"]);

/**
 * Confere uma lista de segredos por ESTRUTURA (lista de permissão, não de proibição):
 *  - array literal: cada item é string literal do conjunto permitido;
 *  - expressão ARM: só as funções concat, if, createArray, and, or, not, empty, variables e
 *    parameters; variables só de flags `com…`; parameters só dentro de empty(...) (condição);
 *    todo literal da expressão está em createArray (e é permitido) ou é nome de flag/parâmetro.
 * Assim, union, format, concat de literais, parâmetro com valor padrão ou variável como item
 * não escondem qual segredo é alcançado.
 */
const FUNCOES_LISTA = new Set(["concat", "if", "createArray", "and", "or", "not", "empty", "variables", "parameters"]);
function conferirListaSegredos(valor, permitidos, { exigirArray = false } = {}) {
  const problemas = [];
  if (Array.isArray(valor)) {
    for (const item of valor) if (typeof item !== "string" || item.startsWith("[") || !permitidos.has(item)) problemas.push(`item fora da lista permitida: ${JSON.stringify(item)}`);
    return problemas;
  }
  if (exigirArray) return [`a lista precisa ser um array literal: ${String(valor ?? "").slice(0, 80)}`];
  const texto = String(valor ?? "");
  if (!/^\[.*\]$/s.test(texto)) return [`lista em formato inesperado: ${texto.slice(0, 80)}`];
  const corpo = texto.slice(1, -1);
  for (const m of corpo.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) if (!FUNCOES_LISTA.has(m[1] ?? "")) problemas.push(`função não permitida na lista: ${m[1]}`);
  for (const m of corpo.matchAll(/variables\('([^']*)'\)/g)) if (!/^com[A-Z][A-Za-z]*$/.test(m[1] ?? "")) problemas.push(`variável não permitida na lista: ${m[1]}`);
  const semCondicao = corpo.replace(/empty\(parameters\('[A-Za-z0-9_]+'\)\)/g, "");
  if (/parameters\(/.test(semCondicao)) problemas.push("parâmetro usado fora de empty(...) na lista");
  // Itens: argumentos de createArray, só 'literal' permitido.
  let restante = semCondicao.replace(/variables\('com[A-Za-z]*'\)/g, "");
  restante = restante.replace(/createArray\(([^()]*)\)/g, (_, args) => {
    const lista = String(args).trim();
    if (lista) {
      for (const arg of lista.split(",").map((a) => a.trim())) {
        const literal = /^'([a-z0-9-]+)'$/.exec(arg)?.[1];
        if (!literal || !permitidos.has(literal)) problemas.push(`item fora da lista permitida: ${arg}`);
      }
    }
    return "LISTA";
  });
  // Sobrou literal fora de createArray ou de nome de flag/parâmetro: recusa.
  if (restante.includes("'")) problemas.push("literal fora de createArray na lista");
  return problemas;
}
const temSegredoColetor = (texto) => /['"]gw-/i.test(texto);
const citaSegredoPainel = (texto) => SEGREDOS_PAINEL.filter((s) => texto.includes(`'${s}'`) || texto.includes(`"${s}"`));

export function verificarTemplate(t, rotulo = "template") {
  const falhas = [];
  const falhar = (msg) => falhas.push(`${rotulo}: ${msg}`);
  const todos = [...recursos(t)];

  for (const { nome, caminho, r, template } of todos) {
    const onde = `${caminho}/${nome}`;

    // 8. Papéis no armazenamento: só o Contributor de dados do Blob, no container, para o coletor.
    if (tipo(r) === "microsoft.authorization/roleassignments") {
      const papelId = expandirExpressao(r.properties?.roleDefinitionId, template);
      const papelBlob = [...PAPEIS_BLOB].find(([guid]) => papelId.includes(guid));
      const escopo = String(r.scope ?? "");
      const noArmazenamento = /Microsoft\.Storage\//i.test(escopo);
      if (papelBlob || noArmazenamento) {
        const principalBlob = String(r.properties?.principalId ?? "");
        if (!papelBlob || (papelBlob[0] !== PAPEL_ANCORA && papelBlob[0] !== PAPEL_TESTEMUNHA)) falhar(`${onde}: papel ${papelBlob?.[1] ?? papelId} no armazenamento (só Storage Blob Data Contributor do coletor e Reader da web)`);
        if (!/blobServices\/containers/i.test(escopo)) falhar(`${onde}: papel de dados do Blob fora do escopo do container da âncora (${escopo || "escopo do deploy"})`);
        if (papelBlob?.[0] === PAPEL_ANCORA && !/^\[parameters\('coletorPrincipalId'\)\]$/.test(principalBlob)) falhar(`${onde}: papel de gravação do Blob para outra identidade que não o coletor`);
        if (papelBlob?.[0] === PAPEL_TESTEMUNHA && !/^\[parameters\('webPrincipalId'\)\]$/.test(principalBlob)) falhar(`${onde}: papel de leitura do Blob para outra identidade que não a web`);
      }
    }

    if (tipo(r) === "microsoft.storage/storageaccounts") {
      const p = r.properties ?? {};
      if (p.allowSharedKeyAccess !== false) falhar(`${onde}: conta de armazenamento aceita chave compartilhada`);
      if (p.publicNetworkAccess !== "Disabled") falhar(`${onde}: conta de armazenamento com acesso de rede público`);
      if (p.networkAcls?.defaultAction !== "Deny") falhar(`${onde}: conta de armazenamento sem negar a rede por padrão`);
      if (p.allowBlobPublicAccess !== false) falhar(`${onde}: conta de armazenamento permite blob público`);
      if (p.supportsHttpsTrafficOnly !== true || p.minimumTlsVersion !== "TLS1_2") falhar(`${onde}: conta de armazenamento aceita HTTP ou TLS antigo`);
      if (p.allowCrossTenantReplication !== false) falhar(`${onde}: conta de armazenamento permite replicação entre tenants`);
      if (p.immutableStorageWithVersioning?.enabled !== true) falhar(`${onde}: conta sem imutabilidade por versão`);
      const doTemplate = todos.filter((x) => x.template === template);
      if (!doTemplate.some((x) => tipo(x.r) === "microsoft.authorization/locks" && x.r.properties?.level === "CanNotDelete")) falhar(`${onde}: conta da âncora sem trava contra exclusão`);
      const regras = doTemplate.filter((x) => tipo(x.r) === "microsoft.insights/scheduledqueryrules" && x.r.properties?.enabled === true).map((x) => JSON.stringify(x.r.properties?.criteria ?? ""));
      const exigidas = [
        ["batimento", (q) => q.includes("gw-ancora-v1") && !q.includes("organizacaoId")],
        ["batimento por organização", (q) => q.includes("gw-ancora-v1") && q.includes("organizacaoId")],
        ["divergência", (q) => q.includes("cadeia de auditoria")],
        ["operação no armazenamento", (q) => q.includes("StorageBlobLogs")],
      ];
      for (const [nome, casa] of exigidas) if (!regras.some(casa)) falhar(`${onde}: sem alerta ligado de ${nome} da âncora`);
      if (!doTemplate.some((x) => tipo(x.r) === "microsoft.insights/activitylogalerts" && x.r.properties?.enabled === true && /immutabilityPolicies\/delete/.test(JSON.stringify(x.r.properties?.condition ?? "")))) falhar(`${onde}: sem alerta ligado do plano de controle da âncora`);
      const diag = doTemplate.find((x) => tipo(x.r) === "microsoft.insights/diagnosticsettings");
      const categorias = new Set((diag?.r.properties?.logs ?? []).filter((l) => l.enabled === true).map((l) => l.category));
      if (!categorias.has("StorageWrite") || !categorias.has("StorageDelete")) falhar(`${onde}: diagnóstico do Blob sem escrita e exclusão ligadas`);
    }
    if (tipo(r) === "microsoft.storage/storageaccounts/blobservices" && r.properties?.isVersioningEnabled !== true) falhar(`${onde}: Blob sem versionamento`);
    if (tipo(r) === "microsoft.storage/storageaccounts/blobservices/containers") {
      const politica = todos.find((x) => tipo(x.r) === "microsoft.storage/storageaccounts/blobservices/containers/immutabilitypolicies" && x.template === template);
      if (r.properties?.immutableStorageWithVersioning?.enabled !== true || !politica) falhar(`${onde}: container sem política de imutabilidade`);
      if (r.properties?.publicAccess !== "None") falhar(`${onde}: container com acesso público`);
      if (politica) {
        const pp = politica.r.properties ?? {};
        if (pp.allowProtectedAppendWrites !== false) falhar(`${onde}: política de imutabilidade com append protegido`);
        const dias = pp.immutabilityPeriodSinceCreationInDays;
        const parametro = /parameters\('([A-Za-z0-9_]+)'\)/.exec(String(dias))?.[1];
        const definicao = parametro && template.parameters ? Object.getOwnPropertyDescriptor(template.parameters, parametro)?.value : undefined;
        const minimo = typeof dias === "number" ? dias : definicao?.minValue;
        if (typeof minimo !== "number" || minimo < 30) falhar(`${onde}: retenção da âncora sem piso de 30 dias`);
      }
    }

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
      // 9. Escopo de papel em segredo só no formato conhecido: a lista do próprio processo, item a item.
      //    Nome montado por expressão (concat, replace) esconderia qual segredo é alcançado.
      if (/Microsoft\.KeyVault\/vaults\/secrets/i.test(escopo)) {
        const lista = /webPrincipalId/.test(principal) ? "segredosWeb" : /coletorPrincipalId|identidadeColetor/i.test(principal) ? "segredosColetor" : null;
        const esperado = lista && `[resourceId('Microsoft.KeyVault/vaults/secrets', parameters('cofreNome'), variables('${lista}')[copyIndex()])]`;
        if (escopo !== esperado) falhar(`${onde}: papel em segredo com escopo fora do formato esperado (${escopo})`);
      }
      // 9. Cada identidade só alcança a conexão de banco do próprio processo.
      if (/webPrincipalId/.test(principal) && citaBancoColetor(texto)) falhar(`${onde}: a identidade da web alcança a database-url-coletor`);
      if (/coletorPrincipalId|identidadeColetor/i.test(principal) && citaBancoWeb(texto)) falhar(`${onde}: a identidade do coletor alcança a database-url da web`);
    }

    // 9. Conexões de banco: cada segredo monta a role do seu processo.
    if (tipo(r) === "microsoft.keyvault/vaults/secrets") {
      const nomeSegredo = String(r.name ?? "");
      const valor = String(r.properties?.value ?? "");
      // Nome literal e conexão começando pela role do processo (nada de outra URL escondida no meio).
      if (!/^\[format\('\{0\}\/\{1\}', parameters\('cofreNome'\), '[a-z0-9-]+'\)\]$/.test(nomeSegredo)) falhar(`${onde}: segredo com nome não literal (${nomeSegredo})`);
      if (citaBancoColetor(nomeSegredo) && !valor.startsWith("[format('postgresql://governorweb_coletor:{0}@")) falhar(`${onde}: database-url-coletor não usa a role governorweb_coletor`);
      if (citaBancoWeb(nomeSegredo) && !valor.startsWith("[format('postgresql://governorweb_app:{0}@")) falhar(`${onde}: database-url não usa a role governorweb_app`);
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
    if (/identidadeColetor/.test(texto)) falhar("a web referencia a identidade do coletor");
    if (citaBancoColetor(texto)) falhar("a web referencia a database-url-coletor");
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
    const textoColetor = expandido(coletor.r, coletor.template);
    for (const s of citaSegredoPainel(textoColetor)) falhar(`o coletor referencia ${s}`);
    // 9. O coletor usa a própria conexão: a database-url-coletor vira a DATABASE_URL dele.
    if (citaBancoWeb(textoColetor)) falhar("o coletor referencia a database-url da web");
    if (!/["']database-url-coletor["']\s*:\s*["']DATABASE_URL["']/.test(textoColetor)) falhar("a DATABASE_URL do coletor não vem da database-url-coletor");
  }

  // 7. Chave do Google condicionada à ausência de federação (template de cima e módulo de segredos)
  const listas = [
    ["segredosColetor (template)", t.variables?.segredosColetor],
    ["segredosColetor (módulo)", todos.find((x) => x.nome === "gravacaoSegredos")?.r?.properties?.template?.variables?.segredosColetor],
  ];
  for (const [onde, valor] of listas) {
    const texto = JSON.stringify(valor ?? "");
    if (texto.includes("gw-google-sa-key-pem") && !/googleWifAudience|comGoogleChave/.test(texto)) falhar(`${onde}: chave do Google entregue ao coletor mesmo com federação`);
    // 9. A lista de segredos do coletor nunca inclui a conexão da web.
    if (citaBancoWeb(texto.replace(/\\"/g, '"'))) falhar(`${onde}: o coletor recebe a database-url da web`);
  }
  // 9. A lista de segredos da web nunca inclui a conexão do coletor.
  const varsSegredos = todos.find((x) => x.nome === "gravacaoSegredos")?.r?.properties?.template?.variables;
  const segredosWeb = JSON.stringify(varsSegredos?.segredosWeb ?? "");
  if (citaBancoColetor(segredosWeb.replace(/\\"/g, '"'))) falhar("segredosWeb (módulo): a web recebe a database-url-coletor");
  // 9. Cada item das listas é literal e pertence ao processo certo (pega nome montado por expressão).
  if (varsSegredos) {
    for (const p of conferirListaSegredos(varsSegredos.segredosWeb, NOMES_WEB, { exigirArray: true })) falhar(`segredosWeb (módulo): ${p}`);
    for (const p of conferirListaSegredos(varsSegredos.segredosColetor, NOMES_COLETOR)) falhar(`segredosColetor (módulo): ${p}`);
  }
  if (t.variables?.segredosColetor !== undefined) for (const p of conferirListaSegredos(t.variables.segredosColetor, NOMES_COLETOR)) falhar(`segredosColetor (template): ${p}`);

  // 8. Com coletor, existe a conta imutável da âncora, o módulo recebe a identidade do coletor e o coletor recebe a URL.
  const moduloAncora = todos.find((x) => x.caminho === "raiz" && tipo(x.r) === "microsoft.resources/deployments" && x.r.properties?.template?.resources && JSON.stringify(x.r.properties.template.resources).includes("immutabilityPolicies"));
  const parametroPrincipal = moduloAncora?.r.properties?.parameters?.coletorPrincipalId;
  const principalAncora = String(typeof parametroPrincipal === "string" ? parametroPrincipal : (parametroPrincipal?.value ?? ""));
  const formatoEsperado = /^\[if\(variables\('comColetor'\), createObject\('value', reference\('identidadeColetor'\)\.principalId\), createObject\('value', ''\)\)\]$/;
  if (moduloAncora && !formatoEsperado.test(principalAncora)) falhar("o módulo da âncora recebe outra identidade que não a do coletor");
  // A testemunha da web recebe a identidade da web (nunca a do coletor) ou nenhuma.
  const parametroWeb = moduloAncora?.r.properties?.parameters?.webPrincipalId;
  const principalWebAncora = String(typeof parametroWeb === "string" ? parametroWeb : (parametroWeb?.value ?? ""));
  if (moduloAncora && principalWebAncora && principalWebAncora !== "[reference('identidade').principalId]") falhar("o módulo da âncora dá a leitura de testemunha a outra identidade que não a da web");
  if (coletor) {
    if (!todos.some((x) => tipo(x.r) === "microsoft.storage/storageaccounts")) falhar("coletor sem a conta imutável da âncora de auditoria");
    if (!expandido(coletor.r, coletor.template).includes("GW_ANCORA_BLOB_URL")) falhar("o coletor não recebe GW_ANCORA_BLOB_URL");
  }
  // A web só recebe a URL do container (testemunha); destinos, arquivo e intervalo são do coletor.
  if (web && /GW_ANCORA_(?!BLOB_URL\b)/.test(expandido(web.r, web.template))) falhar("a web recebe configuração de gravação da âncora de auditoria");
  // A testemunha só liga junto com a gravação no Blob (antes disso o container está vazio e a tela daria falso alarme).
  // Sobre o texto expandido: uma variável no concat do env não esconde outra entrada da URL.
  const envWeb = web ? expandido(web.r, web.template) : "";
  if (web && envWeb.includes("GW_ANCORA_BLOB_URL")) {
    // A entrada precisa estar dentro do if(...) cuja condição é exatamente comColetor e ancoraBlobAtiva.
    const guardada = /if\(and\(variables\('comColetor'\), parameters\('ancoraBlobAtiva'\)\), createArray\(createObject\('name', 'GW_ANCORA_BLOB_URL'/.test(envWeb);
    if (!guardada || envWeb.split("GW_ANCORA_BLOB_URL").length !== 2) falhar("a web recebe a URL da âncora sem depender de ancoraBlobAtiva");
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
