/**
 * Formato comum que todo conector entrega (snapshot). A persistência, a unificação
 * de pessoas e as regras de postura só conhecem este formato, nunca a API de origem.
 */
import { isIP } from "node:net";

export type TipoConta = "USUARIO" | "CONVIDADO" | "SERVICO" | "APLICACAO";
export type TipoGrupo = "SEGURANCA" | "MICROSOFT_365" | "DISTRIBUICAO" | "GOOGLE" | "OUTRO";
export type Resultado = "SUCESSO" | "FALHA" | "DESCONHECIDO";
export type FonteEvento = "ENTRA_LOGIN" | "ENTRA_AUDITORIA" | "GOOGLE_LOGIN" | "GOOGLE_ADMIN";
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
}

export interface PapelColetado {
  contaIdExterno: string;
  papelIdExterno: string;
  papelNome: string;
  escopo: string;
  atribuicao: "ATIVA" | "ELEGIVEL";
  privilegiado: boolean;
  terminaEm: Date | null;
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

export interface Snapshot {
  contas: ContaColetada[];
  grupos: GrupoColetado[];
  papeis: PapelColetado[];
  licencas: LicencaColetada[];
  eventos: EventoColetado[];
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
