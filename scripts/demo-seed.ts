/**
 * Dados FICTÍCIOS de demonstração (Empresa Demo) para os prints do README.
 * Não é usado pelo produto. Exige um banco de laboratório vazio.
 *
 *   DATABASE_URL=... DATABASE_URL_COLETOR=... DATABASE_URL_MIGRATE=... npx tsx --conditions=react-server scripts/demo-seed.ts
 *
 * Como em produção, o que a web faz (conectores, histórico da fila) usa a role da web e o que
 * vem da coleta (contas, eventos, postura, heartbeat) usa a role do coletor (issue #52).
 */
import "dotenv/config";
import { Client } from "pg";
import { comOrganizacao } from "@/lib/db/prisma";
import { persistirSnapshot } from "@/lib/identidade/persistir";
import { unificarPessoas } from "@/lib/identidade/unificar";
import { derivarPapeisViaGruposEntra } from "@/lib/identidade/devops-entra";
import { recalcularPostura } from "@/lib/postura/avaliar";
import { registrarDeteccoes } from "@/lib/deteccao/gravar";
import type { EventoParaDeteccao } from "@/lib/deteccao/regras";
import { calcularMudancas } from "@/lib/drift/calcular";
import { capturarEstadoAnterior, registrarMudancas } from "@/lib/drift/gravar";
import { enfileirarAlertas } from "@/lib/alertas/fila";
import type { AplicativoColetado, ContaColetada, DispositivoColetado, EventoColetado, Snapshot } from "@/lib/coleta/tipos";

const agora = new Date();
const dias = (n: number) => new Date(agora.getTime() - n * 86_400_000);
const horas = (n: number) => new Date(agora.getTime() - n * 3_600_000);
const GA = "62e90394-69f5-4237-9190-012177145e10";
const SEC = "194ae4cb-b126-40b2-bd5b-6091b380977d";
const USR = "fe930be7-5e62-47db-91af-98c3a49a38b1";
const dom = "empresa-demo.com.br";

type P = { id: string; nome: string; login: string; mat?: string; dep: string; cargo: string; on?: boolean; ultimo?: number; mfa?: boolean | null; forte?: boolean; metodos?: string[]; tipo?: ContaColetada["tipo"]; email?: string };

const pessoasMs: P[] = [
  { id: "ms-ana", nome: "Ana Souza", login: "ana.souza", mat: "1001", dep: "Segurança da Informação", cargo: "Coordenadora de SI", ultimo: 0.1, mfa: true, forte: true, metodos: ["fido2SecurityKey", "microsoftAuthenticatorPush"] },
  { id: "ms-bruno", nome: "Bruno Lima", login: "bruno.lima", mat: "1002", dep: "Infraestrutura", cargo: "Analista de Infraestrutura", ultimo: 0.3, mfa: false, metodos: [] },
  { id: "ms-carla", nome: "Carla Mendes", login: "carla.mendes", mat: "1003", dep: "Financeiro", cargo: "Analista Financeira", ultimo: 128, mfa: true, metodos: ["microsoftAuthenticatorPush"] },
  { id: "ms-diego", nome: "Diego Rocha", login: "diego.rocha", mat: "1004", dep: "Comercial", cargo: "Executivo de Contas", on: false, ultimo: 40, mfa: true, metodos: ["softwareOneTimePasscode"] },
  { id: "ms-eduardo", nome: "Eduardo Nunes", login: "eduardo.nunes", mat: "1005", dep: "Tecnologia", cargo: "Desenvolvedor", ultimo: 1, mfa: true, metodos: ["microsoftAuthenticatorPush"] },
  { id: "ms-fernanda", nome: "Fernanda Alves", login: "fernanda.alves", mat: "1006", dep: "Jurídico", cargo: "Advogada", ultimo: 2, mfa: true, forte: true, metodos: ["passKeyDeviceBound"] },
  { id: "ms-gustavo", nome: "Gustavo Pires", login: "gustavo.pires", mat: "1007", dep: "Infraestrutura", cargo: "Gerente de TI", ultimo: 0.5, mfa: true, metodos: ["microsoftAuthenticatorPush", "sms"] },
  { id: "ms-helena", nome: "Helena Castro", login: "helena.castro", mat: "1008", dep: "Recursos Humanos", cargo: "Analista de RH", ultimo: 3, mfa: true, metodos: ["microsoftAuthenticatorPush"] },
  { id: "ms-igor", nome: "Igor Martins", login: "igor.martins", mat: "1009", dep: "Comercial", cargo: "Vendedor", ultimo: 95, mfa: false, metodos: [] },
  { id: "ms-guest", nome: "Consultoria Parceira", login: "contato_parceira.test#EXT#@empresademo.onmicrosoft.com", email: "contato@parceira.test", dep: "", cargo: "", tipo: "CONVIDADO", ultimo: 210, mfa: null },
];

const pessoasGoogle: P[] = [
  { id: "g-ana", nome: "Ana Souza", login: "ana.souza", dep: "Segurança da Informação", cargo: "Coordenadora de SI", ultimo: 0.2, mfa: true },
  { id: "g-diego", nome: "Diego Rocha", login: "diego.rocha", dep: "Comercial", cargo: "Executivo de Contas", ultimo: 4, mfa: true },
  { id: "g-eduardo", nome: "Eduardo Nunes", login: "eduardo.nunes", dep: "Tecnologia", cargo: "Desenvolvedor", ultimo: 1, mfa: true },
  { id: "g-gustavo", nome: "Gustavo Pires", login: "gustavo.pires", dep: "Infraestrutura", cargo: "Gerente de TI", ultimo: 2, mfa: false },
  { id: "g-joana", nome: "Joana Ribeiro", login: "joana.ribeiro", dep: "Marketing", cargo: "Analista de Marketing", ultimo: 6, mfa: true },
];

function conta(p: P, google: boolean): ContaColetada {
  const email = p.email ?? `${p.login}@${dom}`;
  return {
    idExterno: p.id,
    login: p.tipo === "CONVIDADO" ? p.login : email,
    email,
    nomeExibicao: p.nome,
    tipo: p.tipo ?? "USUARIO",
    habilitada: p.on ?? true,
    ultimoLoginEm: p.ultimo === undefined ? null : horas(p.ultimo * 24),
    criadaNaOrigemEm: dias(400),
    matricula: google ? null : (p.mat ?? null),
    departamento: p.dep || null,
    cargo: p.cargo || null,
    mfaRegistrado: p.mfa ?? null,
    mfaResistentePhishing: google ? null : p.mfa === null || p.mfa === undefined ? null : p.forte === true,
    mfaMetodos: google ? (p.mfa ? ["2sv"] : []) : (p.metodos ?? []),
    dados: {},
  };
}

function eventosLogin(): EventoColetado[] {
  const e: EventoColetado[] = [];
  const locais = [["Rio de Janeiro", "BR", "203.0.113.10"], ["São Paulo", "BR", "203.0.113.44"]] as const;
  let n = 0;
  for (const [i, p] of ["ms-ana", "ms-bruno", "ms-eduardo", "ms-gustavo", "ms-fernanda"].entries()) {
    for (let k = 0; k < 6; k++) {
      const [cidade, pais, ip] = locais[(i + k) % 2] ?? locais[0];
      e.push({
        idExterno: `si-${n++}`, ocorridoEm: horas(2 + k * 9 + i), classeUid: 3002, atividade: "Login", resultado: "SUCESSO",
        atorIdExterno: p, atorLogin: null, alvo: null, ip, pais, cidade, aplicativo: ["Office 365", "Microsoft Teams", "Azure Portal", "SharePoint Online"][k % 4] ?? null,
        fonte: "ENTRA_LOGIN", detalhes: { codigoErro: 0 },
      });
    }
  }
  // Fase 1c (detecções): Bruno, sem MFA, tem a senha descoberta a partir de Lisboa: 12 senhas erradas
  // e um login com sucesso 15 minutos depois do último login dele no Brasil (força bruta + viagem impossível).
  for (let k = 0; k < 12; k++) e.push({ idExterno: `si-f${k}`, ocorridoEm: horas(29.99 - k * 0.02), classeUid: 3002, atividade: "Login", resultado: "FALHA", atorIdExterno: "ms-bruno", atorLogin: `bruno.lima@${dom}`, alvo: null, ip: "198.51.100.7", pais: "PT", cidade: "Lisboa", aplicativo: "Azure Portal", fonte: "ENTRA_LOGIN", detalhes: { codigoErro: 50126, motivoFalha: "Senha inválida" } });
  e.push({ idExterno: "si-pt", ocorridoEm: horas(29.75), classeUid: 3002, atividade: "Login", resultado: "SUCESSO", atorIdExterno: "ms-bruno", atorLogin: `bruno.lima@${dom}`, alvo: null, ip: "198.51.100.7", pais: "PT", cidade: "Lisboa", aplicativo: "Azure Portal", fonte: "ENTRA_LOGIN", detalhes: { codigoErro: 0 } });
  // Gustavo (Global Admin): rajada de MFA negado vinda dos EUA (fadiga de MFA), sem login com sucesso.
  for (let k = 0; k < 6; k++) e.push({ idExterno: `si-m${k}`, ocorridoEm: horas(6 - k * 0.03), classeUid: 3002, atividade: "Login", resultado: "FALHA", atorIdExterno: "ms-gustavo", atorLogin: `gustavo.pires@${dom}`, alvo: null, ip: "192.0.2.55", pais: "US", cidade: "Ashburn", aplicativo: "Office 365", fonte: "ENTRA_LOGIN", detalhes: { codigoErro: 500121, motivoFalha: "Falha na autenticação forte" } });
  e.push({ idExterno: "au-1", ocorridoEm: horas(50), classeUid: 3005, atividade: "Add member to role", resultado: "SUCESSO", atorIdExterno: "ms-ana", atorLogin: `ana.souza@${dom}`, alvo: `bruno.lima@${dom}`, ip: null, pais: null, cidade: null, aplicativo: null, fonte: "ENTRA_AUDITORIA", detalhes: { categoria: "RoleManagement", tipoAlvo: "User", papelTemplate: USR, papelNome: "User Administrator", papelPrivilegiado: true } });
  // Eduardo consente um app desconhecido com acesso ao e-mail e aos arquivos (consent phishing).
  e.push({ idExterno: "au-3", ocorridoEm: horas(20), classeUid: 6003, atividade: "Consent to application", resultado: "SUCESSO", atorIdExterno: "ms-eduardo", atorLogin: `eduardo.nunes@${dom}`, alvo: "PDF Converter Online", ip: null, pais: null, cidade: null, aplicativo: null, fonte: "ENTRA_AUDITORIA", detalhes: { categoria: "ApplicationManagement", tipoAlvo: "ServicePrincipal", permissoes: "[] => [[Scope: Mail.ReadWrite Files.ReadWrite.All offline_access User.Read, ]]", permissoesAltas: "Mail.ReadWrite Files.ReadWrite.All", consentimentoAdmin: false } });
  e.push({ idExterno: "au-2", ocorridoEm: horas(70), classeUid: 3001, atividade: "Update user", resultado: "SUCESSO", atorIdExterno: "ms-ana", atorLogin: `ana.souza@${dom}`, alvo: `diego.rocha@${dom}`, ip: null, pais: null, cidade: null, aplicativo: null, fonte: "ENTRA_AUDITORIA", detalhes: { categoria: "UserManagement" } });
  return e;
}

// Log de auditoria do Azure DevOps fictício (#43): mudanças de acesso feitas pela Ana e um PAT do Diego.
function eventosDevOps(): EventoColetado[] {
  const ev = (id: string, h: number, ator: string, atividade: string, area: string, acao: string, classe: 3005 | 6003, extra: Record<string, string> = {}): EventoColetado => ({
    idExterno: id, ocorridoEm: horas(h), classeUid: classe, atividade, resultado: "SUCESSO", atorIdExterno: null, atorLogin: `${ator}@${dom}`, alvo: null,
    ip: "203.0.113.10", pais: null, cidade: null, aplicativo: "Azure DevOps", fonte: "DEVOPS_AUDITORIA", detalhes: { area, acao, categoria: "modify", ...extra },
  });
  return [
    ev("dv-1", 5, "ana.souza", "Adicionou Eduardo Nunes ao grupo [Pagamentos]\\Project Administrators", "Group", "Group.UpdateGroupMembership.Add", 3005, { projeto: "Pagamentos" }),
    ev("dv-2", 26, "ana.souza", "Alterou a política de branch do repositório pagamentos-api", "Policy", "Policy.PolicyConfigModified", 6003, { projeto: "Pagamentos" }),
    ev("dv-3", 3, "diego.rocha", "Criou um token de acesso pessoal com escopo total", "Token", "Token.PatCreateEvent", 3005, { autenticacao: "Session" }),
  ];
}

// Aplicativos e devices fictícios (v0.2.0-alpha.1). dias(n) = n dias atrás; negativo = no futuro.
const cred = (id: string, tipo: "SEGREDO" | "CERTIFICADO", nome: string | null, inicio: number, fim: number) => ({ idExterno: id, tipo, nome, inicio: dias(inicio), fim: dias(fim) });
const app = (id: string, nome: string, extra: Partial<AplicativoColetado>): AplicativoColetado => ({
  idExterno: id, appId: `0000aaaa-0000-0000-0000-${id.padStart(12, "0").slice(-12)}`, nome, tipo: "REGISTRO", doProprioTenant: true, habilitado: null, donos: [], criadoNaOrigemEm: dias(500), credenciais: [], ...extra,
});
const aplicativosMs: AplicativoColetado[] = [
  app("000000000001", "Integração ERP", { donos: [`gustavo.pires@${dom}`, `bruno.lima@${dom}`], credenciais: [cred("s-erp", "SEGREDO", "produção", 170, -12)] }),
  app("000000000002", "Portal de clientes (legado)", { credenciais: [cred("s-portal", "SEGREDO", null, 400, 6)] }),
  app("000000000003", "Sincronização RH", { donos: [`helena.castro@${dom}`], credenciais: [cred("s-rh", "SEGREDO", "sync", 30, -700), cred("c-rh", "CERTIFICADO", "CN=sync-rh", 30, -335)] }),
  app("000000000004", "Pipeline de deploy", { donos: [`eduardo.nunes@${dom}`], credenciais: [cred("c-deploy", "CERTIFICADO", "CN=deploy", 60, -305)] }),
  app("000000000005", "Relatórios BI", { donos: [`carla.mendes@${dom}`], credenciais: [cred("s-bi-old", "SEGREDO", "antigo", 380, 15), cred("s-bi", "SEGREDO", "atual", 15, -165)] }),
  app("000000000009", "SSO do fornecedor de ponto", { tipo: "SERVICE_PRINCIPAL", doProprioTenant: false, habilitado: true, criadoNaOrigemEm: null, credenciais: [cred("c-saml", "CERTIFICADO", "Certificado SAML", 340, -25)] }),
];
const disp = (id: string, extra: Partial<DispositivoColetado>): DispositivoColetado => ({
  idExterno: id, nome: null, sistema: "Windows", versaoSistema: "11 24H2", origem: "ENTRA", vinculo: "Ingressado no Entra", conformidade: "CONFORME", gerenciado: true, criptografado: true, habilitado: true, ultimoContatoEm: horas(3), contas: [], ...extra,
});
const dispositivosMs: DispositivoColetado[] = [
  disp("d-ana", { nome: "NB-SI-001", contas: ["ms-ana"] }),
  disp("d-bruno", { nome: "NB-INFRA-014", criptografado: false, conformidade: "NAO_CONFORME", contas: ["ms-bruno"] }),
  disp("d-bruno-cel", { nome: "iPhone de Bruno", sistema: "iOS", versaoSistema: "18.2", vinculo: "Registrado (pessoal)", gerenciado: false, criptografado: null, conformidade: "DESCONHECIDA", contas: ["ms-bruno"] }),
  disp("d-carla", { nome: "NB-FIN-007", contas: ["ms-carla"], ultimoContatoEm: horas(24 * 45) }),
  disp("d-eduardo", { nome: "MBP-DEV-003", sistema: "macOS", versaoSistema: "15.2", contas: ["ms-eduardo"] }),
  disp("d-gustavo", { nome: "NB-INFRA-001", contas: ["ms-gustavo"] }),
  disp("intune:m-sala", { nome: "SALA-REUNIAO-02", origem: "INTUNE", vinculo: "Gerenciado pelo Intune", contas: [] }),
];
const dispositivosGoogle: DispositivoColetado[] = [
  disp("mob-joana", { nome: "Pixel 8", sistema: "Android", versaoSistema: "15", origem: "GOOGLE_MOVEL", vinculo: "ANDROID", gerenciado: true, contas: [`joana.ribeiro@${dom}`] }),
  disp("cros-diego", { nome: "Chromebook", sistema: "ChromeOS", versaoSistema: "131", origem: "GOOGLE_CHROMEOS", vinculo: "Gerenciado pelo Google", criptografado: null, conformidade: "DESCONHECIDA", contas: [`diego.rocha@${dom}`] }),
];

// Azure DevOps fictício (v0.2.0-alpha.2): Diego segue ativo e admin da coleção depois de desligado no Entra.
const devops = (id: string, nome: string, login: string, nivel: string, ultimoDias: number | null, extra: Partial<ContaColetada> = {}): ContaColetada => ({
  idExterno: id, login: `${login}@${dom}`, email: `${login}@${dom}`, nomeExibicao: nome, tipo: "USUARIO", habilitada: true,
  ultimoLoginEm: ultimoDias === null ? null : dias(ultimoDias), criadaNaOrigemEm: dias(700), matricula: null, departamento: null, cargo: null,
  mfaRegistrado: null, mfaResistentePhishing: null, mfaMetodos: [], dados: { nivelAcesso: nivel, statusLicenca: "active", origem: "aad", idNaOrigem: id.replace("aad.", "ms-") }, ...extra,
});
const contasDevOps: ContaColetada[] = [
  devops("aad.ana", "Ana Souza", "ana.souza", "Basic", 1),
  devops("aad.diego", "Diego Rocha", "diego.rocha", "Basic", 6),
  devops("aad.eduardo", "Eduardo Nunes", "eduardo.nunes", "Basic + Test Plans", 0.2),
  devops("aad.gustavo", "Gustavo Pires", "gustavo.pires", "Basic", 2),
  devops("aad.igor", "Igor Martins", "igor.martins", "Stakeholder", 150),
];

/** Roda `fn` com a conexão do coletor: prisma.ts escolhe o cliente pela DATABASE_URL vigente. */
async function comoColetor<T>(fn: () => Promise<T>): Promise<T> {
  const web = process.env.DATABASE_URL;
  if (!process.env.DATABASE_URL_COLETOR) throw new Error("Defina DATABASE_URL_COLETOR (role governorweb_coletor).");
  process.env.DATABASE_URL = process.env.DATABASE_URL_COLETOR;
  try {
    return await fn();
  } finally {
    process.env.DATABASE_URL = web;
  }
}

async function main() {
  const dona = new Client({ connectionString: process.env.DATABASE_URL_MIGRATE });
  await dona.connect();
  const org = (await dona.query("INSERT INTO organizacao (nome) VALUES ('Empresa Demo') RETURNING id")).rows[0].id as string;
  const op = (await dona.query("SELECT operador_registrar_login('ENTRA', 'demo-ana', 'ana.souza@empresa-demo.com.br', 'Ana Souza') AS id")).rows[0].id as string;
  const leitor = (await dona.query("SELECT operador_registrar_login('ENTRA', 'demo-igor', 'auditoria@empresa-demo.com.br', 'Auditoria Interna') AS id")).rows[0].id as string;
  await dona.query("INSERT INTO membro (organizacao_id, operador_id, papel) VALUES ($1, $2, 'ADMIN'), ($1, $3, 'LEITOR')", [org, op, leitor]);
  // O que `npm run autorizar` faria em produção (T38): sem isso o banco recusa os conectores.
  await dona.query(
    `INSERT INTO identificador_autorizado (organizacao_id, tipo, identificador, autorizado_por, motivo)
     VALUES ($1, 'MICROSOFT', '11111111-2222-3333-4444-555555555555', 'demo-seed', 'demonstração'),
            ($1, 'GOOGLE', lower($2), 'demo-seed', 'demonstração'),
            ($1, 'AZURE_DEVOPS', 'empresa-demo', 'demo-seed', 'demonstração')`,
    [org, dom],
  );

  const ctx = { organizacaoId: org, operadorId: op };
  const estadoConector: [string, Date][] = [];
  const agendamentos: [string, number, Date][] = [];
  // Web: cadastro dos conectores.
  const [ms, gg, dv] = await comOrganizacao(ctx, async (tx) => [
    await tx.conector.create({ data: { organizacaoId: org, tipo: "MICROSOFT", nome: "Tenant Empresa Demo", identificadorExterno: "11111111-2222-3333-4444-555555555555" } }),
    await tx.conector.create({ data: { organizacaoId: org, tipo: "GOOGLE", nome: "Workspace Empresa Demo", identificadorExterno: dom, configuracao: { adminDelegado: `admin@${dom}` } } }),
    await tx.conector.create({ data: { organizacaoId: org, tipo: "AZURE_DEVOPS", nome: "Azure DevOps Empresa Demo", identificadorExterno: "empresa-demo", configuracao: { tenantId: "11111111-2222-3333-4444-555555555555" } } }),
  ] as const);
  const snapDv: Snapshot = {
    contas: contasDevOps,
    grupos: [
      // O grupo "TI - Administradores" do Entra está dentro do PCA: Ana vira admin da coleção por ele (#43).
      {
        idExterno: "vssgp.pca", nome: "[empresa-demo]\\Project Collection Administrators", email: null, tipo: "SEGURANCA", membros: ["aad.diego", "aad.gustavo"],
        dados: { papelAdmin: { papelIdExterno: "devops:project-collection-administrators", papelNome: "Project Collection Administrators", escopo: "Organização do Azure DevOps" }, gruposEntra: [{ objectId: "grp-ti", nome: "TI - Administradores" }] },
      },
      { idExterno: "vssgp.padm", nome: "[Pagamentos]\\Project Administrators", email: null, tipo: "SEGURANCA", membros: ["aad.eduardo"] },
      { idExterno: "vssgp.contrib", nome: "[Pagamentos]\\Contributors", email: null, tipo: "SEGURANCA", membros: ["aad.ana", "aad.eduardo", "aad.igor"] },
    ],
    papeis: [
      { contaIdExterno: "aad.diego", papelIdExterno: "devops:project-collection-administrators", papelNome: "Project Collection Administrators", escopo: "Organização do Azure DevOps", atribuicao: "ATIVA", privilegiado: true, terminaEm: null },
      { contaIdExterno: "aad.gustavo", papelIdExterno: "devops:project-collection-administrators", papelNome: "Project Collection Administrators", escopo: "Organização do Azure DevOps", atribuicao: "ATIVA", privilegiado: true, terminaEm: null },
      { contaIdExterno: "aad.eduardo", papelIdExterno: "devops:project-administrators:pagamentos", papelNome: "Project Administrators", escopo: "Projeto Pagamentos", atribuicao: "ATIVA", privilegiado: true, terminaEm: null },
    ],
    licencas: [],
    eventos: eventosDevOps(),
    avisos: [],
  };

  const snapMs: Snapshot = {
    contas: pessoasMs.map((p) => conta(p, false)),
    grupos: [
      { idExterno: "grp-ti", nome: "TI - Administradores", email: null, tipo: "SEGURANCA", membros: ["ms-ana", "ms-bruno", "ms-gustavo"] },
      { idExterno: "grp-todos", nome: "Todos os colaboradores", email: `todos@${dom}`, tipo: "MICROSOFT_365", membros: pessoasMs.filter((p) => !p.tipo).map((p) => p.id) },
      { idExterno: "grp-fin", nome: "Financeiro", email: null, tipo: "SEGURANCA", membros: ["ms-carla"] },
    ],
    papeis: [
      { contaIdExterno: "ms-ana", papelIdExterno: GA, papelNome: "Global Administrator", escopo: "/", atribuicao: "ATIVA", privilegiado: true, terminaEm: null },
      { contaIdExterno: "ms-gustavo", papelIdExterno: GA, papelNome: "Global Administrator", escopo: "/", atribuicao: "ATIVA", privilegiado: true, terminaEm: null },
      { contaIdExterno: "ms-bruno", papelIdExterno: USR, papelNome: "User Administrator", escopo: "/", atribuicao: "ATIVA", privilegiado: true, terminaEm: null },
      { contaIdExterno: "ms-ana", papelIdExterno: SEC, papelNome: "Security Administrator", escopo: "/", atribuicao: "ELEGIVEL", privilegiado: true, terminaEm: dias(-180) },
      { contaIdExterno: "ms-eduardo", papelIdExterno: "9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3", papelNome: "Application Administrator", escopo: "/", atribuicao: "ATIVA", privilegiado: true, terminaEm: null },
    ],
    licencas: pessoasMs.filter((p) => !p.tipo).map((p) => ({ contaIdExterno: p.id, skuId: "sku-e3", skuNome: "Microsoft 365 E3" })),
    eventos: eventosLogin(),
    aplicativos: aplicativosMs,
    dispositivos: dispositivosMs,
    avisos: [],
    // Configuração fictícia do tenant (M7): MFA para todos e legado bloqueado, mas a exigência de chave
    // para admins ainda em modo relatório, SMS habilitado e consentimento de usuário liberado.
    configuracao: {
      fonte: "MICROSOFT",
      padroesSeguranca: false,
      acessoCondicional: [
        { id: "ca-1", nome: "MFA para todos", estado: "enabled", todosUsuarios: true, rolesIncluidas: [], exclusoes: 1, todosApps: true, clientesLegados: false, bloqueia: false, exigeMfa: true, forcaAutenticacao: null, fluxoCodigoDispositivo: false, riscoUsuario: [], riscoLogin: [] },
        { id: "ca-2", nome: "Bloquear autenticação legada", estado: "enabled", todosUsuarios: true, rolesIncluidas: [], exclusoes: 1, todosApps: true, clientesLegados: true, bloqueia: true, exigeMfa: false, forcaAutenticacao: null, fluxoCodigoDispositivo: false, riscoUsuario: [], riscoLogin: [] },
        { id: "ca-3", nome: "Chave de segurança para administradores (piloto)", estado: "enabledForReportingButNotEnforced", todosUsuarios: false, rolesIncluidas: [GA], exclusoes: 0, todosApps: true, clientesLegados: false, bloqueia: false, exigeMfa: false, forcaAutenticacao: "00000000-0000-0000-0000-000000000004", fluxoCodigoDispositivo: false, riscoUsuario: [], riscoLogin: [] },
      ],
      autorizacao: { usuariosCriamApps: false, politicasConsentimento: ["ManagePermissionGrantsForSelf.microsoft-user-default-low"], convitesDe: "adminsAndGuestInviters", papelConvidado: "10dae51f-b6af-4016-8d66-8c2a99b929b3" },
      fluxoConsentimentoAdmin: true,
      metodos: [{ id: "Fido2", habilitado: true }, { id: "MicrosoftAuthenticator", habilitado: true }, { id: "Sms", habilitado: true }],
      migracaoMetodos: "migrationComplete",
      dominios: [{ nome: dom, verificado: true, federado: false, validadeSenhaDias: 2_147_483_647 }],
    },
  };
  const snapGg: Snapshot = {
    contas: pessoasGoogle.map((p) => conta(p, true)),
    grupos: [{ idExterno: "gg-todos", nome: "todos@empresa-demo.com.br", email: `todos@${dom}`, tipo: "GOOGLE", membros: pessoasGoogle.map((p) => p.id) }],
    papeis: [{ contaIdExterno: "g-gustavo", papelIdExterno: "super-admin", papelNome: "Super Admin", escopo: "/", atribuicao: "ATIVA", privilegiado: true, terminaEm: null }],
    licencas: [],
    eventos: [
      { idExterno: "gl-1", ocorridoEm: horas(5), classeUid: 3002, atividade: "login_success", resultado: "SUCESSO", atorIdExterno: "g-diego", atorLogin: `diego.rocha@${dom}`, alvo: null, ip: "203.0.113.90", pais: null, cidade: null, aplicativo: "Google Workspace", fonte: "GOOGLE_LOGIN", detalhes: {} },
      { idExterno: "gl-2", ocorridoEm: horas(8), classeUid: 3002, atividade: "login_success", resultado: "SUCESSO", atorIdExterno: "g-ana", atorLogin: `ana.souza@${dom}`, alvo: null, ip: "203.0.113.10", pais: null, cidade: null, aplicativo: "Google Workspace", fonte: "GOOGLE_LOGIN", detalhes: {} },
    ],
    dispositivos: dispositivosGoogle,
    avisos: [],
    // Configuração fictícia do Workspace (M7): 2SV imposta na raiz, mas não na OU de terceiros, sem
    // exigir chave e com confiança no dispositivo; senha de 10 caracteres.
    configuracao: {
      fonte: "GOOGLE",
      politicas: [
        { tipo: "security.two_step_verification_enforcement", unidade: "orgUnits/empresa-demo", grupo: null, sistema: false, valor: { enforcedFrom: "2026-03-01T00:00:00Z" } },
        { tipo: "security.two_step_verification_enforcement", unidade: "orgUnits/terceiros", grupo: null, sistema: false, valor: {} },
        { tipo: "security.two_step_verification_enforcement_factor", unidade: "orgUnits/empresa-demo", grupo: null, sistema: false, valor: { allowedSignInFactorSet: "NO_TELEPHONY" } },
        { tipo: "security.two_step_verification_device_trust", unidade: "orgUnits/empresa-demo", grupo: null, sistema: false, valor: { allowTrustingDevice: true } },
        { tipo: "security.session_controls", unidade: "orgUnits/empresa-demo", grupo: null, sistema: false, valor: { webSessionDuration: "43200s" } },
        { tipo: "security.password", unidade: "orgUnits/empresa-demo", grupo: null, sistema: false, valor: { minimumLength: 10, allowedStrength: "STRONG", enforceRequirementsAtLogin: true, allowReuse: false, expirationDuration: "0s" } },
        { tipo: "security.super_admin_account_recovery", unidade: "orgUnits/empresa-demo", grupo: null, sistema: false, valor: { enableAccountRecovery: false } },
        { tipo: "security.less_secure_apps", unidade: "orgUnits/empresa-demo", grupo: null, sistema: true, valor: { allowLessSecureApps: false } },
        { tipo: "api_controls.unconfigured_third_party_apps", unidade: "orgUnits/empresa-demo", grupo: null, sistema: false, valor: { accessLevel: "ALLOW_SIGN_IN_ONLY" } },
      ],
    },
  };

  // Coleta anterior do Entra (linha de base do drift): o Bruno ainda tinha MFA e não era User
  // Administrator, a Carla estava desabilitada, a Fernanda era Exchange Administrator e o app de BI
  // não tinha a credencial nova.
  const snapMsAnterior: Snapshot = {
    ...snapMs,
    contas: snapMs.contas.map((c) => (c.idExterno === "ms-bruno" ? { ...c, mfaRegistrado: true, mfaMetodos: ["microsoftAuthenticatorPush"] } : c.idExterno === "ms-carla" ? { ...c, habilitada: false } : c)),
    papeis: [
      ...snapMs.papeis.filter((p) => !(p.contaIdExterno === "ms-bruno" && p.papelIdExterno === USR)),
      { contaIdExterno: "ms-fernanda", papelIdExterno: "29232cdf-9323-42fd-ade2-1d097af3e4de", papelNome: "Exchange Administrator", escopo: "/", atribuicao: "ATIVA", privilegiado: true, terminaEm: null },
    ],
    aplicativos: aplicativosMs.map((a) => ({ ...a, credenciais: a.credenciais.filter((c) => c.idExterno !== "s-bi") })),
    eventos: [],
  };

  // Coletor: o que vem da coleta.
  const postura = await comoColetor(() => comOrganizacao(ctx, async (tx) => {
    await persistirSnapshot(tx, org, ms.id, snapMsAnterior, new Date(agora.getTime() - 2 * 86_400_000));
    const anterior = await capturarEstadoAnterior(tx, ms.id);
    const eventosMs: { eventos?: EventoParaDeteccao[] } = {};
    await persistirSnapshot(tx, org, ms.id, snapMs, agora, eventosMs);
    await persistirSnapshot(tx, org, gg.id, snapGg, agora);
    await persistirSnapshot(tx, org, dv.id, snapDv, agora);
    await unificarPessoas(tx, org);
    await derivarPapeisViaGruposEntra(tx, org, agora);
    const p = await recalcularPostura(tx, org, agora);
    const deteccoes = await registrarDeteccoes(tx, org, eventosMs.eventos ?? []);
    const mudancas = await registrarMudancas(tx, { organizacaoId: org, conectorId: ms.id, coletaId: null, mudancas: calcularMudancas(anterior, snapMs, { linhaDeBase: false }) });
    // Alertas como o coletor enfileiraria com quatro canais configurados, cada um com a sua severidade mínima.
    const configDemo = {
      severidadeMinima: "ALTA" as const,
      urlPublica: null,
      canais: [
        { canal: "WEBHOOK" as const, url: new URL("https://alertas.exemplo.test/webhook"), segredo: null, severidadeMinima: "ALTA" as const },
        { canal: "EMAIL" as const, host: "smtp.exemplo.test", porta: 587, semTls: false, usuario: null, senha: null, de: "governorweb@empresa-demo.com.br", para: ["soc@empresa-demo.com.br"], severidadeMinima: "ALTA" as const },
        { canal: "SENTINEL" as const, endpoint: new URL("https://gw-demo.brazilsouth-1.ingest.monitor.azure.com"), dcrId: `dcr-${"0".repeat(32)}`, stream: "Custom-GovernorWebAlertas_CL", clientId: undefined, severidadeMinima: "MEDIA" as const },
        { canal: "JIRA" as const, url: new URL("https://empresa-demo.atlassian.net"), email: "bot@empresa-demo.com.br", token: "demo", projeto: "SEG", tipo: "Task", severidadeMinima: "ALTA" as const },
      ],
    };
    await enfileirarAlertas(tx, org, [
      ...deteccoes.gravadas.map((d) => ({ origem: "DETECCAO" as const, referenciaId: d.id, categoria: d.regra, severidade: d.severidade })),
      ...mudancas.gravadas.map((m) => ({ origem: "MUDANCA" as const, referenciaId: m.id, categoria: m.tipo, severidade: m.severidade })),
    ], configDemo);
    // Entregues, menos o último do webhook, que espera nova tentativa (o receptor demorou a responder).
    const fila = await tx.alertaSaida.findMany({ orderBy: { criadoEm: "asc" }, select: { id: true, canal: true } });
    const ultimoWebhook = fila.filter((a) => a.canal === "WEBHOOK").at(-1)?.id;
    for (const a of fila) {
      await tx.alertaSaida.update({
        where: { id: a.id },
        data: a.id !== ultimoWebhook ? { estado: "ENVIADO", tentativas: 1, enviadoEm: agora } : { tentativas: 1, ultimoErro: "tempo esgotado", proximaTentativaEm: new Date(agora.getTime() + 5 * 60_000) },
      });
    }
    // Coletor de demonstração "vivo" (heartbeat recente).
    await tx.$executeRaw`SELECT coletor_heartbeat('demo-coletor:1', '0.3.0-alpha.5')`;
    return p;
  }, { timeoutMs: 120_000 }));

  // Histórico da fila: na vida real nasce da web (pedido) e do coletor (encerramento); aqui entra
  // pronto pela role dona, só na demonstração.
  const coleta = (c: string, criadaEm: Date, extra: { estado?: string; modo?: string; origem?: string; resumo?: object; erro?: string }) =>
    dona.query(
      `INSERT INTO coleta (organizacao_id, conector_id, solicitada_por, estado, modo, origem, criada_em, iniciada_em, concluida_em, resumo, erro)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $7, $8::jsonb, $9)`,
      [org, c, op, extra.estado ?? "CONCLUIDA", extra.modo ?? "COMPLETA", extra.origem ?? "MANUAL", criadaEm, JSON.stringify(extra.resumo ?? {}), extra.erro ?? null],
    );

  // Microsoft: histórico com uma falha antiga, um teste de acesso e a coleta de 1 hora atrás (em dia).
  const nMs = snapMs.contas.length;
  await coleta(ms.id, horas(74), { resumo: { contas: nMs, eventosNovos: snapMs.eventos.length - 5, constatacoesAbertas: postura.abertas, duracaoSegundos: 21 } });
  await coleta(ms.id, horas(50), { estado: "FALHOU", erro: "Graph: sem permissão para ler usuários (403). Confira o consentimento do administrador do tenant." });
  await coleta(ms.id, horas(49), { modo: "TESTE", resumo: { teste: true, verificado: "token obtido e leitura de usuários permitida no tenant", duracaoSegundos: 2 } });
  await coleta(ms.id, horas(26), { resumo: { contas: nMs, eventosNovos: 2, constatacoesAbertas: postura.abertas, duracaoSegundos: 19 } });
  // Coletas automáticas a cada 6 horas desde ontem (agendamento salvo pela Ana).
  await coleta(ms.id, horas(13), { origem: "AGENDADA", resumo: { contas: nMs, eventosNovos: 4, constatacoesAbertas: postura.abertas, duracaoSegundos: 14 } });
  await coleta(ms.id, horas(7), { origem: "AGENDADA", resumo: { contas: nMs, eventosNovos: 1, constatacoesAbertas: postura.abertas, duracaoSegundos: 11 } });
  await coleta(ms.id, horas(1), { origem: "AGENDADA", resumo: { contas: nMs, eventosNovos: 3, constatacoesAbertas: postura.abertas, duracaoSegundos: 12, avisos: "roles elegíveis (PIM): sem permissão ou licença no tenant" } });
  estadoConector.push([ms.id, horas(1)]);
  agendamentos.push([ms.id, 6, horas(30)]);

  // Google: última coleta há 30 horas, para mostrar o alerta de lacuna ("Atenção").
  await coleta(gg.id, horas(54), { resumo: { contas: snapGg.contas.length, eventosNovos: snapGg.eventos.length, constatacoesAbertas: postura.abertas, duracaoSegundos: 9 } });
  await coleta(gg.id, horas(30), { resumo: { contas: snapGg.contas.length, eventosNovos: 0, constatacoesAbertas: postura.abertas, duracaoSegundos: 7 } });
  estadoConector.push([gg.id, horas(30)]);

  // Azure DevOps: coleta de 2 horas atrás.
  await coleta(dv.id, horas(2), { resumo: { contas: snapDv.contas.length, grupos: snapDv.grupos.length, constatacoesAbertas: postura.abertas, duracaoSegundos: 6 } });
  estadoConector.push([dv.id, horas(2)]);
  agendamentos.push([dv.id, 24, horas(48)]);
  await dona.end();

  // Web: agendamento salvo pela Ana.
  await comOrganizacao(ctx, async (tx) => {
    for (const [id, h, em] of agendamentos) await tx.conector.update({ where: { id }, data: { agendamentoHoras: h, agendadoPor: op, agendadoEm: em } });
  });
  // Web: a Ana já reconheceu a rajada de MFA do Gustavo (triagem registrada).
  await comOrganizacao(ctx, async (tx) => {
    const rajada = await tx.deteccao.findFirst({ where: { regra: "RAJADA_MFA" }, select: { id: true } });
    if (rajada) await tx.deteccao.update({ where: { id: rajada.id }, data: { estado: "RECONHECIDA", triadaPor: op, notaTriagem: "Gustavo confirmou que não aprovou; senha trocada e sessões revogadas." } });
  });
  // Web: revisões de acesso. A de convidados (encerrada) e a semestral de contas privilegiadas (em
  // andamento). A Ana não decide a própria conta: o banco recusa (segregação de funções).
  const decidir = async (tx: Parameters<Parameters<typeof comOrganizacao>[1]>[0], revisaoId: string, loginParcial: string, decisao: "MANTER" | "REVOGAR", justificativa: string | null, conectorNome?: string) => {
    // Todas as contas da pessoa no escopo (Entra, Google, DevOps), uma decisão por item.
    for (const item of await tx.revisaoItem.findMany({ where: { revisaoId, contaLogin: { startsWith: loginParcial }, ...(conectorNome ? { conectorNome } : {}) }, select: { id: true } })) {
      await tx.revisaoItem.update({ where: { id: item.id }, data: { decisao, justificativa, decididaPor: op } });
    }
  };
  const revisoes = await comOrganizacao(ctx, async (tx) => {
    const [{ id: convidados } = { id: "" }] = await tx.$queryRaw<{ id: string }[]>`SELECT revisao_abrir('Convidados externos (4º trimestre)', 'CONVIDADOS', NULL, now() + interval '15 days') AS id`;
    await decidir(tx, convidados, "contato_parceira", "REVOGAR", "Contrato com a parceira terminou em novembro; remover o convidado do tenant.");
    await tx.$queryRaw`SELECT revisao_encerrar(${convidados}::uuid)`;
    const [{ id: admins } = { id: "" }] = await tx.$queryRaw<{ id: string }[]>`SELECT revisao_abrir('Revisão semestral de contas privilegiadas (1º sem. 2027)', 'PRIVILEGIADAS', NULL, now() + interval '14 days') AS id`;
    await decidir(tx, admins, "gustavo.pires", "MANTER", null);
    await decidir(tx, admins, "bruno.lima", "REVOGAR", "Analista de infraestrutura não precisa de User Administrator; atender pelos pedidos de acesso.");
    await decidir(tx, admins, "eduardo.nunes", "REVOGAR", "Application Administrator foi temporário para a migração do ERP, já concluída.", "Tenant Empresa Demo");
    return { convidados, admins };
  }, { timeoutMs: 30_000 });
  // Dona (só na demonstração): a revisão de convidados aconteceu há dois meses.
  const donaDemo = new Client({ connectionString: process.env.DATABASE_URL_MIGRATE });
  await donaDemo.connect();
  try {
    await donaDemo.query("BEGIN");
    await donaDemo.query("SELECT set_config('app.org_id', $1, true)", [org]);
    await donaDemo.query("ALTER TABLE revisao_item DISABLE TRIGGER USER");
    await donaDemo.query("UPDATE revisao_acesso SET criada_em = now() - interval '75 days', prazo_em = now() - interval '60 days', encerrada_em = now() - interval '61 days' WHERE id = $1", [revisoes.convidados]);
    await donaDemo.query("UPDATE revisao_item SET decidida_em = now() - interval '66 days' WHERE revisao_id = $1 AND decidida_em IS NOT NULL", [revisoes.convidados]);
    await donaDemo.query("UPDATE revisao_acesso SET criada_em = now() - interval '3 days' WHERE id = $1", [revisoes.admins]);
    await donaDemo.query("ALTER TABLE revisao_item ENABLE TRIGGER USER");
    await donaDemo.query("COMMIT");
  } finally {
    await donaDemo.end();
  }
  // Coletor: a coleta seguinte já não traz o Application Administrator do Eduardo (revogação aplicada);
  // o User Administrator do Bruno continua lá (acesso ainda existe).
  await comoColetor(() => comOrganizacao(ctx, (tx) => tx.papelAtribuido.deleteMany({ where: { papelNome: "Application Administrator" } })));
  // Coletor: estado e última coleta de cada conector.
  await comoColetor(() => comOrganizacao(ctx, async (tx) => {
    for (const [id, em] of estadoConector) await tx.conector.update({ where: { id }, data: { estado: "ATIVO", ultimaColetaEm: em } });
  }));
  console.log(JSON.stringify({ org, op }));
}

void main();
