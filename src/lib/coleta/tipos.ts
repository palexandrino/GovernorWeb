/**
 * Formato comum que todo conector entrega (snapshot). A persistência, a unificação
 * de pessoas e as regras de postura só conhecem este formato, nunca a API de origem.
 */
import { isIP } from "node:net";

export type TipoConta = "USUARIO" | "CONVIDADO" | "SERVICO" | "APLICACAO";
export type TipoGrupo = "SEGURANCA" | "MICROSOFT_365" | "DISTRIBUICAO" | "GOOGLE" | "OUTRO";
export type Resultado = "SUCESSO" | "FALHA" | "DESCONHECIDO";
export type FonteEvento = "ENTRA_LOGIN" | "ENTRA_AUDITORIA" | "GOOGLE_LOGIN" | "GOOGLE_ADMIN" | "DEVOPS_AUDITORIA";
/** OCSF: 3001 Account Change, 3002 Authentication, 3005 User Access Management, 6003 API Activity. */
export type ClasseOcsf = 3001 | 3002 | 3005 | 6003;
export type ValorSimples = string | number | boolean | null;

export interface ContaColetada {
  idExterno: string;
  login: string | null;
  email: string | null;
  nomeExibicao: string | null;
  tipo: TipoConta;
  habilitada: boolean | null;
  ultimoLoginEm: Date | null;
  criadaNaOrigemEm: Date | null;
  matricula: string | null;
  departamento: string | null;
  cargo: string | null;
  mfaRegistrado: boolean | null;
  mfaResistentePhishing: boolean | null;
  mfaMetodos: string[];
  dados: Record<string, ValorSimples>;
}

export interface GrupoColetado {
  idExterno: string;
  nome: string;
  email: string | null;
  tipo: TipoGrupo;
  /** idExterno das contas membros (só contas que existem no snapshot entram na base). */
  membros: string[];
  /**
   * Metadados do grupo (opcional). No Azure DevOps, os grupos de administração guardam o papel
   * e os grupos do Entra aninhados neles, para a derivação de papéis (#43).
   */
  dados?: { papelAdmin: { papelIdExterno: string; papelNome: string; escopo: string }; gruposEntra: { objectId: string; nome: string }[] };
}

export interface PapelColetado {
  contaIdExterno: string;
  papelIdExterno: string;
  papelNome: string;
  escopo: string;
  atribuicao: "ATIVA" | "ELEGIVEL";
  privilegiado: boolean;
  terminaEm: Date | null;
  /**
   * Só no Entra: a atribuição ativa é a ativação de uma role elegível (PIM, `assignmentType`
   * Activated). Ausente = a fonte não disse. Não é gravado; serve ao drift (M8).
   */
  ativacaoPim?: boolean;
}

export interface LicencaColetada {
  contaIdExterno: string;
  skuId: string;
  skuNome: string;
}

export interface EventoColetado {
  idExterno: string;
  ocorridoEm: Date;
  classeUid: ClasseOcsf;
  atividade: string;
  resultado: Resultado;
  /** Conta de origem do evento, quando a fonte informa o id. */
  atorIdExterno: string | null;
  atorLogin: string | null;
  alvo: string | null;
  ip: string | null;
  pais: string | null;
  cidade: string | null;
  aplicativo: string | null;
  fonte: FonteEvento;
  detalhes: Record<string, ValorSimples>;
}

/** Metadados de segredo ou certificado (o valor nunca é coletado). */
export interface CredencialColetada {
  idExterno: string;
  tipo: "SEGREDO" | "CERTIFICADO";
  nome: string | null;
  inicio: Date | null;
  fim: Date | null;
}

export interface AplicativoColetado {
  idExterno: string;
  appId: string | null;
  nome: string;
  tipo: "REGISTRO" | "SERVICE_PRINCIPAL";
  doProprioTenant: boolean | null;
  habilitado: boolean | null;
  /** Logins ou nomes dos donos (no máximo 50). */
  donos: string[];
  criadoNaOrigemEm: Date | null;
  credenciais: CredencialColetada[];
}

export type OrigemDispositivo = "ENTRA" | "INTUNE" | "GOOGLE_MOVEL" | "GOOGLE_CHROMEOS";

export interface DispositivoColetado {
  idExterno: string;
  nome: string | null;
  sistema: string | null;
  versaoSistema: string | null;
  origem: OrigemDispositivo;
  vinculo: string | null;
  conformidade: "CONFORME" | "NAO_CONFORME" | "DESCONHECIDA";
  gerenciado: boolean | null;
  /** undefined = a fonte que informa (Intune) não foi lida nesta coleta: o valor salvo é mantido. */
  criptografado: boolean | null | undefined;
  habilitado: boolean | null;
  ultimoContatoEm: Date | null;
  /** idExterno das contas donas ou usuárias (ou o login, quando a fonte só dá o e-mail). */
  contas: string[];
}

/**
 * Configuração de segurança do tenant (M7, v0.4.0-alpha.1): só o necessário para as regras de
 * postura (SCuBA), sem dado pessoal. Cada parte nula = não lida nesta coleta (permissão ou licença
 * ausente): as regras daquela parte não rodam, e o motivo vai para os avisos.
 */
export interface PoliticaAcessoCondicional {
  id: string;
  nome: string;
  /** enabled, disabled ou enabledForReportingButNotEnforced. */
  estado: string;
  todosUsuarios: boolean;
  /** IDs de template das roles incluídas. */
  rolesIncluidas: string[];
  /** Quantidade de usuários, grupos e roles excluídos (só a contagem, sem identificar ninguém). */
  exclusoes: number;
  todosApps: boolean;
  /** Bloqueia clientes de autenticação legada (Exchange ActiveSync e outros). */
  clientesLegados: boolean;
  bloqueia: boolean;
  exigeMfa: boolean;
  /** ID da força de autenticação exigida (ex.: resistente a phishing). */
  forcaAutenticacao: string | null;
  riscoUsuario: string[];
  riscoLogin: string[];
  /** Condição de fluxo de autenticação: código de dispositivo. */
  fluxoCodigoDispositivo: boolean;
}

export interface ConfiguracaoMicrosoft {
  fonte: "MICROSOFT";
  padroesSeguranca: boolean | null;
  acessoCondicional: PoliticaAcessoCondicional[] | null;
  autorizacao: { usuariosCriamApps: boolean | null; politicasConsentimento: string[]; convitesDe: string | null; papelConvidado: string | null } | null;
  fluxoConsentimentoAdmin: boolean | null;
  metodos: { id: string; habilitado: boolean }[] | null;
  migracaoMetodos: string | null;
  dominios: { nome: string; verificado: boolean; federado: boolean; validadeSenhaDias: number | null }[] | null;
}

export interface PoliticaGoogle {
  /** Tipo da configuração sem o prefixo "settings/" (ex.: security.two_step_verification_enforcement). */
  tipo: string;
  /** Unidade organizacional ou grupo a que a política se aplica (identificador do Google). */
  unidade: string | null;
  grupo: string | null;
  /** Política padrão do sistema (type SYSTEM) em vez de definida por um administrador. */
  sistema: boolean;
  valor: Record<string, string | number | boolean | null>;
}

export interface ConfiguracaoGoogle {
  fonte: "GOOGLE";
  politicas: PoliticaGoogle[] | null;
}

export type ConfiguracaoTenant = ConfiguracaoMicrosoft | ConfiguracaoGoogle;

export interface Snapshot {
  contas: ContaColetada[];
  grupos: GrupoColetado[];
  papeis: PapelColetado[];
  licencas: LicencaColetada[];
  eventos: EventoColetado[];
  /** Fase 1b (opcionais: fontes que ainda não coletam deixam vazio). */
  aplicativos?: AplicativoColetado[];
  dispositivos?: DispositivoColetado[];
  /**
   * Partes do inventário lidas com sucesso nesta coleta. A persistência só remove itens dessas
   * partes: um 403 numa fonte (ex.: Intune sem licença) não apaga o que veio dela antes.
   * Ausente = todas as partes presentes na lista foram lidas.
   */
  tiposAplicativoLidos?: AplicativoColetado["tipo"][];
  origensDispositivoLidas?: OrigemDispositivo[];
  /**
   * Tipos de atribuição de role que NÃO puderam ser lidos nesta coleta (ex.: elegíveis do PIM sem
   * licença P2). A persistência mantém as roles desse tipo como estavam e o drift não as compara:
   * uma falha de leitura não vira "todo mundo perdeu a role" nem, na volta, "todo mundo ganhou".
   */
  atribuicoesNaoLidas?: PapelColetado["atribuicao"][];
  /** Configuração de segurança do tenant (M7). Ausente = não lida nesta coleta (a anterior fica). */
  configuracao?: ConfiguracaoTenant;
  /** Partes que não puderam ser coletadas (ex.: permissão ou licença ausente). Sem dado pessoal. */
  avisos: string[];
}

/** Corta texto para caber nas colunas e remove caracteres de controle. */
export function texto(valor: unknown, max: number): string | null {
  if (typeof valor !== "string") return null;
  // Remove caracteres de controle vindos da API.
  const limpo = valor.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return limpo === "" ? null : limpo.slice(0, max);
}

export function data(valor: unknown): Date | null {
  if (typeof valor !== "string" || valor === "") return null;
  const d = new Date(valor);
  return Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1990 ? null : d;
}

export function emailOuNulo(valor: unknown): string | null {
  const t = texto(valor, 320);
  return t && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t) ? t.toLowerCase() : null;
}

/** IP válido (v4 ou v6) ou nulo; o banco recusaria um valor inválido na coluna inet. */
export function ipOuNulo(valor: unknown): string | null {
  const t = texto(valor, 45);
  if (!t) return null;
  return isIP(t) === 0 ? null : t;
}
