/**
 * Detecções de ameaça de identidade (M12), no estilo Sigma: cada regra é um objeto declarativo
 * (seleção por campos, contagem numa janela, sequência ou correlação de países) e o avaliador
 * abaixo é uma função pura. O coletor chama `avaliarDeteccoes` com os eventos que acabou de coletar,
 * sem ler a timeline do banco. Documentação das regras e de como ajustar: docs/deteccoes.md.
 */
import type { FonteEvento, Resultado, ValorSimples } from "@/lib/coleta/tipos";
import type { Severidade } from "@/lib/postura/regras";

/** Evento já normalizado (OCSF) e ligado às contas do GovernorWeb. */
export interface EventoParaDeteccao {
  idExterno: string;
  conectorId: string;
  /** Conta de quem fez (ator). */
  contaId: string | null;
  /** Conta que sofreu a ação (alvo), quando o alvo é uma conta conhecida. */
  contaAlvoId: string | null;
  ocorridoEm: Date;
  fonte: FonteEvento;
  classeUid: number;
  atividade: string;
  resultado: Resultado;
  atorLogin: string | null;
  alvo: string | null;
  ip: string | null;
  pais: string | null;
  aplicativo: string | null;
  detalhes: Readonly<Record<string, ValorSimples>>;
}

/** Último login com sucesso conhecido da conta (estado guardado entre coletas). */
export interface UltimoLogin {
  contaId: string;
  ocorridoEm: Date;
  pais: string;
}

export interface DeteccaoCalculada {
  regra: string;
  chave: string;
  severidade: Severidade;
  titulo: string;
  contaId: string | null;
  conectorId: string;
  ocorridaEm: Date;
  detalhes: Record<string, ValorSimples>;
}

/**
 * Seleção: todos os campos informados precisam bater (E). Listas valem como OU.
 * `detalhe` compara o valor exato; `detalheTem` quebra o texto em termos (espaço, vírgula, ponto e
 * vírgula) e exige ao menos um termo da lista, sem diferenciar maiúsculas.
 */
export interface Selecao {
  fonte?: readonly FonteEvento[];
  classeUid?: readonly number[];
  atividade?: readonly string[];
  resultado?: Resultado;
  detalhe?: Readonly<Record<string, readonly (string | number | boolean)[]>>;
  detalheTem?: Readonly<Record<string, readonly string[]>>;
  /** Valores que excluem o evento (ex.: interrupções normais do login). */
  detalheExceto?: Readonly<Record<string, readonly (string | number | boolean)[]>>;
}

interface RegraBase {
  id: string;
  titulo: string;
  descricao: string;
  severidade: Severidade;
  /** Técnica do MITRE ATT&CK. */
  mitre: { id: string; nome: string };
  recomendacao: string;
}

export type RegraDeteccao =
  | (RegraBase & {
      tipo: "EVENTO";
      selecao: readonly Selecao[];
      /** De quem é a detecção: quem fez ou quem recebeu (ex.: a role). */
      contaDe: "ator" | "alvo";
      /** Sobe a severidade quando o evento também bate nesta seleção. */
      elevarSe?: { selecao: Selecao; severidade: Severidade };
    })
  | (RegraBase & {
      tipo: "CONTAGEM";
      selecao: readonly Selecao[];
      limiar: number;
      janelaMin: number;
    })
  | (RegraBase & {
      tipo: "SEQUENCIA";
      falhas: readonly Selecao[];
      sucesso: readonly Selecao[];
      limiar: number;
      janelaMin: number;
    })
  | (RegraBase & {
      tipo: "VIAGEM";
      selecao: readonly Selecao[];
      janelaMin: number;
    });

/**
 * Códigos do Entra que são interrupção normal do fluxo de login (MFA exigido, "manter conectado",
 * troca de senha), não tentativa errada de senha. Não entram na contagem de força bruta.
 */
const CODIGOS_SENHA_ERRADA = [50126, 50053] as const;
/** 500121: falha na etapa de autenticação forte (inclui MFA negado pelo usuário). */
const CODIGO_MFA_NEGADO = 500121;

import { PERMISSOES_ALTAS } from "./permissoes";

export { PERMISSOES_ALTAS };

/** Template da role Global Administrator (igual em todo tenant; ver ROLES_PRIVILEGIADAS no coletor). */
export const GLOBAL_ADMIN_TEMPLATE = "62e90394-69f5-4237-9190-012177145e10";

/**
 * Atribuição de role no Entra: direto no diretório e pelo PIM (permanente ou com prazo).
 * A ativação de uma role elegível ("PIM activation") é uso normal e não entra.
 */
const ATRIBUICOES_ROLE_DIRETORIO = ["Add member to role", "Add eligible member to role"] as const;
const ATRIBUICOES_ROLE_PIM = [
  "Add member to role in PIM completed (permanent)",
  "Add member to role in PIM completed (timebound)",
  "Add eligible member to role in PIM completed (permanent)",
  "Add eligible member to role in PIM completed (timebound)",
] as const;
/**
 * O PIM replica no diretório cada ativação de role elegível (e cada atribuição feita por ele) como
 * "Add member to role" iniciado pelo app MS-PIM: esses ficam de fora, e a atribuição pelo PIM é
 * apontada pelo evento do próprio PIM, sem duplicar.
 */
const APP_PIM = ["MS-PIM", "MS-PIM-Fairfax", "MS-PIM-Mooncake"] as const;

const LOGIN_SUCESSO_ENTRA: Selecao = { fonte: ["ENTRA_LOGIN"], classeUid: [3002], resultado: "SUCESSO" };

export const REGRAS_DETECCAO: readonly RegraDeteccao[] = [
  {
    id: "VIAGEM_IMPOSSIVEL",
    tipo: "VIAGEM",
    titulo: "Viagem impossível",
    descricao: "Dois logins com sucesso da mesma conta em países diferentes em menos de 2 horas.",
    severidade: "ALTA",
    mitre: { id: "T1078", nome: "Valid Accounts" },
    recomendacao: "Confirmar com a pessoa. Se não reconhecer, revogar as sessões, trocar a senha e revisar os métodos de MFA. VPN e proxy corporativo podem causar falso positivo.",
    selecao: [LOGIN_SUCESSO_ENTRA],
    janelaMin: 120,
  },
  {
    id: "FORCA_BRUTA_SUCESSO",
    tipo: "SEQUENCIA",
    titulo: "Login com sucesso depois de várias senhas erradas",
    descricao: "10 ou mais senhas erradas em 30 minutos seguidas de um login com sucesso da mesma conta.",
    severidade: "ALTA",
    mitre: { id: "T1110", nome: "Brute Force" },
    recomendacao: "Tratar como possível senha descoberta: revogar sessões, trocar a senha e conferir de onde veio o login com sucesso.",
    falhas: [
      { fonte: ["ENTRA_LOGIN"], classeUid: [3002], resultado: "FALHA", detalhe: { codigoErro: CODIGOS_SENHA_ERRADA } },
      { fonte: ["GOOGLE_LOGIN"], classeUid: [3002], atividade: ["login_failure"] },
    ],
    sucesso: [
      LOGIN_SUCESSO_ENTRA,
      { fonte: ["GOOGLE_LOGIN"], classeUid: [3002], atividade: ["login_success"] },
    ],
    limiar: 10,
    janelaMin: 30,
  },
  {
    id: "RAJADA_MFA",
    tipo: "CONTAGEM",
    titulo: "Rajada de MFA negado",
    descricao: "5 ou mais falhas na etapa de MFA da mesma conta em 15 minutos, padrão de fadiga de MFA.",
    severidade: "ALTA",
    mitre: { id: "T1621", nome: "Multi-Factor Authentication Request Generation" },
    recomendacao: "A senha provavelmente já foi descoberta. Trocar a senha, revogar sessões e migrar a conta para MFA resistente a phishing ou com number matching.",
    selecao: [{ fonte: ["ENTRA_LOGIN"], classeUid: [3002], detalhe: { codigoErro: [CODIGO_MFA_NEGADO] } }],
    limiar: 5,
    janelaMin: 15,
  },
  {
    id: "NOVO_ADMIN",
    tipo: "EVENTO",
    titulo: "Role privilegiada atribuída",
    descricao: "Uma conta recebeu role privilegiada no Entra ID (atribuição ativa ou elegível) ou no Google Workspace.",
    severidade: "ALTA",
    mitre: { id: "T1098.003", nome: "Account Manipulation: Additional Cloud Roles" },
    recomendacao: "Confirmar que a atribuição tem pedido aprovado. Se não tiver, remover a role e investigar a conta de quem atribuiu.",
    selecao: [
      { fonte: ["ENTRA_AUDITORIA"], atividade: ATRIBUICOES_ROLE_DIRETORIO, resultado: "SUCESSO", detalhe: { papelPrivilegiado: [true] }, detalheExceto: { iniciadoPorApp: APP_PIM } },
      { fonte: ["ENTRA_AUDITORIA"], atividade: ATRIBUICOES_ROLE_PIM, resultado: "SUCESSO", detalhe: { papelPrivilegiado: [true] } },
      { fonte: ["GOOGLE_ADMIN"], atividade: ["ASSIGN_ROLE", "GRANT_ADMIN_PRIVILEGE"] },
    ],
    contaDe: "alvo",
    elevarSe: { selecao: { detalhe: { papelTemplate: [GLOBAL_ADMIN_TEMPLATE] } }, severidade: "CRITICA" },
  },
  {
    id: "CONSENTIMENTO_PERMISSAO_ALTA",
    tipo: "EVENTO",
    titulo: "Consentimento de aplicativo com permissão alta",
    descricao: "Um aplicativo recebeu acesso amplo a e-mail, arquivos ou ao diretório, por consentimento, por concessão delegada via API ou por permissão de aplicação.",
    severidade: "ALTA",
    mitre: { id: "T1528", nome: "Steal Application Access Token" },
    recomendacao: "Conferir o aplicativo e o editor. Se for desconhecido, revogar o consentimento, desabilitar o service principal e restringir o consentimento de usuários.",
    // `permissoesAltas` é calculado pelo coletor sobre o texto inteiro, só o lado novo da mudança.
    selecao: [{ fonte: ["ENTRA_AUDITORIA"], atividade: ["Consent to application", "Add delegated permission grant", "Add app role assignment to service principal"], resultado: "SUCESSO", detalheTem: { permissoesAltas: PERMISSOES_ALTAS } }],
    contaDe: "ator",
  },
];

// ─── Avaliação ───────────────────────────────────────────────────────────────

const MINUTO = 60_000;

function termos(v: ValorSimples | undefined): Set<string> {
  if (typeof v !== "string") return new Set();
  return new Set(v.split(/[\s,;]+/).map((t) => t.trim().toLowerCase()).filter(Boolean));
}

function bateValor(lista: readonly (string | number | boolean)[], v: ValorSimples | undefined): boolean {
  return v !== undefined && v !== null && lista.includes(v);
}

export function bate(e: EventoParaDeteccao, s: Selecao): boolean {
  if (s.fonte && !s.fonte.includes(e.fonte)) return false;
  if (s.classeUid && !s.classeUid.includes(e.classeUid)) return false;
  if (s.atividade && !s.atividade.includes(e.atividade)) return false;
  if (s.resultado && s.resultado !== e.resultado) return false;
  const detalhes = new Map(Object.entries(e.detalhes));
  for (const [campo, lista] of Object.entries(s.detalhe ?? {})) if (!bateValor(lista, detalhes.get(campo))) return false;
  for (const [campo, lista] of Object.entries(s.detalheExceto ?? {})) if (bateValor(lista, detalhes.get(campo))) return false;
  for (const [campo, lista] of Object.entries(s.detalheTem ?? {})) {
    const t = termos(detalhes.get(campo));
    if (!lista.some((x) => t.has(x.toLowerCase()))) return false;
  }
  return true;
}

const bateAlguma = (e: EventoParaDeteccao, lista: readonly Selecao[]) => lista.some((s) => bate(e, s));
const porHorario = (a: { ocorridoEm: Date }, b: { ocorridoEm: Date }) => a.ocorridoEm.getTime() - b.ocorridoEm.getTime();

function agruparPorConta(eventos: readonly EventoParaDeteccao[]): Map<string, EventoParaDeteccao[]> {
  const grupos = new Map<string, EventoParaDeteccao[]>();
  for (const e of eventos) {
    if (!e.contaId) continue;
    const g = grupos.get(e.contaId);
    if (g) g.push(e);
    else grupos.set(e.contaId, [e]);
  }
  for (const g of grupos.values()) g.sort(porHorario);
  return grupos;
}

/** Texto curto para a evidência (a coluna tem limite de tamanho). */
const curto = (v: ValorSimples | undefined, n = 200): string | null => (typeof v === "string" ? v.slice(0, n) : v === undefined || v === null ? null : String(v).slice(0, n));

function avaliarEvento(r: Extract<RegraDeteccao, { tipo: "EVENTO" }>, eventos: readonly EventoParaDeteccao[]): DeteccaoCalculada[] {
  const saida: DeteccaoCalculada[] = [];
  for (const e of eventos) {
    if (!bateAlguma(e, r.selecao)) continue;
    const contaId = r.contaDe === "alvo" ? e.contaAlvoId : e.contaId;
    const severidade = r.elevarSe && bate(e, r.elevarSe.selecao) ? r.elevarSe.severidade : r.severidade;
    const papel = curto(e.detalhes.papelNome ?? e.detalhes.ROLE_NAME, 120);
    const app = curto(e.alvo ?? e.aplicativo, 120);
    saida.push({
      regra: r.id,
      chave: `${e.conectorId}:${e.idExterno}`,
      severidade,
      titulo: r.id === "NOVO_ADMIN" ? `${r.titulo}: ${papel ?? "role"} para ${curto(e.alvo, 120) ?? "conta"}` : `${r.titulo}: ${app ?? "aplicativo"}`,
      contaId,
      conectorId: e.conectorId,
      ocorridaEm: e.ocorridoEm,
      detalhes: {
        evento: e.idExterno.slice(0, 255),
        atividade: e.atividade.slice(0, 200),
        ator: curto(e.atorLogin, 320),
        alvo: curto(e.alvo, 320),
        papel,
        permissoesAltas: curto(e.detalhes.permissoesAltas, 300),
        permissoes: curto(e.detalhes.permissoes, 300),
        consentimentoAdmin: typeof e.detalhes.consentimentoAdmin === "boolean" ? e.detalhes.consentimentoAdmin : null,
        ip: e.ip,
      },
    });
  }
  return saida;
}

function avaliarContagem(r: Extract<RegraDeteccao, { tipo: "CONTAGEM" }>, eventos: readonly EventoParaDeteccao[]): DeteccaoCalculada[] {
  const saida: DeteccaoCalculada[] = [];
  const janela = r.janelaMin * MINUTO;
  for (const [contaId, lista] of agruparPorConta(eventos.filter((e) => bateAlguma(e, r.selecao)))) {
    let inicio = 0;
    let suprimirAte = -Infinity;
    for (const [i, atual] of lista.entries()) {
      while ((lista.at(inicio) as EventoParaDeteccao).ocorridoEm.getTime() < atual.ocorridoEm.getTime() - janela) inicio++;
      const n = i - inicio + 1;
      if (n < r.limiar || atual.ocorridoEm.getTime() <= suprimirAte) continue;
      const primeiro = lista.at(inicio) as EventoParaDeteccao;
      saida.push({
        regra: r.id,
        chave: `${atual.conectorId}:${atual.idExterno}`,
        severidade: r.severidade,
        titulo: `${r.titulo}: ${curto(atual.atorLogin, 200) ?? "conta"}`,
        contaId,
        conectorId: atual.conectorId,
        ocorridaEm: primeiro.ocorridoEm,
        detalhes: {
          ocorrencias: n,
          janelaMinutos: r.janelaMin,
          primeiraEm: primeiro.ocorridoEm.toISOString(),
          ultimaEm: atual.ocorridoEm.toISOString(),
          ip: atual.ip,
          pais: atual.pais,
          eventos: lista.slice(inicio, i + 1).slice(-10).map((e) => e.idExterno.slice(0, 80)).join(" "),
        },
      });
      // Uma detecção por rajada: só volta a disparar depois que a janela inteira passar.
      suprimirAte = atual.ocorridoEm.getTime() + janela;
    }
  }
  return saida;
}

function avaliarSequencia(r: Extract<RegraDeteccao, { tipo: "SEQUENCIA" }>, eventos: readonly EventoParaDeteccao[]): DeteccaoCalculada[] {
  const saida: DeteccaoCalculada[] = [];
  const janela = r.janelaMin * MINUTO;
  const relevantes = eventos.filter((e) => bateAlguma(e, r.falhas) || bateAlguma(e, r.sucesso));
  for (const [contaId, lista] of agruparPorConta(relevantes)) {
    const falhas: EventoParaDeteccao[] = [];
    let suprimirAte = -Infinity;
    for (const e of lista) {
      if (bateAlguma(e, r.falhas)) {
        falhas.push(e);
        continue;
      }
      // Sucesso: conta as falhas dentro da janela anterior.
      const recentes = falhas.filter((f) => f.ocorridoEm.getTime() >= e.ocorridoEm.getTime() - janela);
      // Uma detecção por janela, como na contagem (e como a supressão contra o banco).
      if (recentes.length >= r.limiar && e.ocorridoEm.getTime() > suprimirAte) {
        suprimirAte = e.ocorridoEm.getTime() + janela;
        const primeira = recentes[0] as EventoParaDeteccao;
        saida.push({
          regra: r.id,
          chave: `${e.conectorId}:${e.idExterno}`,
          severidade: r.severidade,
          titulo: `${r.titulo}: ${curto(e.atorLogin, 200) ?? "conta"}`,
          contaId,
          conectorId: e.conectorId,
          ocorridaEm: e.ocorridoEm,
          detalhes: {
            falhas: recentes.length,
            janelaMinutos: r.janelaMin,
            primeiraFalhaEm: primeira.ocorridoEm.toISOString(),
            sucessoEm: e.ocorridoEm.toISOString(),
            ipSucesso: e.ip,
            paisSucesso: e.pais,
            ipsFalha: [...new Set(recentes.map((f) => f.ip).filter(Boolean))].slice(0, 5).join(" ") || null,
            evento: e.idExterno.slice(0, 255),
          },
        });
      }
      // Depois de um sucesso, a contagem recomeça.
      falhas.length = 0;
    }
  }
  return saida;
}

interface Login {
  ocorridoEm: Date;
  pais: string;
  evento: EventoParaDeteccao | null;
}

function avaliarViagem(
  r: Extract<RegraDeteccao, { tipo: "VIAGEM" }>,
  eventos: readonly EventoParaDeteccao[],
  ultimos: ReadonlyMap<string, UltimoLogin>,
): { deteccoes: DeteccaoCalculada[]; ultimos: UltimoLogin[] } {
  const deteccoes: DeteccaoCalculada[] = [];
  const atualizados: UltimoLogin[] = [];
  const janela = r.janelaMin * MINUTO;
  const comPais = eventos.filter((e) => e.pais && /^[A-Z]{2}$/.test(e.pais) && bateAlguma(e, r.selecao));
  const contas = new Set([...comPais.map((e) => e.contaId).filter((c): c is string => !!c)]);
  const grupos = agruparPorConta(comPais);
  for (const contaId of contas) {
    const logins: Login[] = (grupos.get(contaId) ?? []).map((e) => ({ ocorridoEm: e.ocorridoEm, pais: e.pais as string, evento: e }));
    const anterior = ultimos.get(contaId);
    // O estado guardado entra na sequência como um login sem evento (não dispara sozinho).
    if (anterior) logins.push({ ocorridoEm: anterior.ocorridoEm, pais: anterior.pais, evento: null });
    logins.sort(porHorario);
    for (const [i, b] of logins.entries()) {
      const a = logins.at(i - 1);
      if (i === 0 || !a) continue;
      const intervalo = b.ocorridoEm.getTime() - a.ocorridoEm.getTime();
      if (!b.evento || a.pais === b.pais || intervalo > janela || intervalo < 0) continue;
      deteccoes.push({
        regra: r.id,
        chave: `${b.evento.conectorId}:${b.evento.idExterno}`,
        severidade: r.severidade,
        titulo: `${r.titulo}: ${a.pais} → ${b.pais} (${curto(b.evento.atorLogin, 200) ?? "conta"})`,
        contaId,
        conectorId: b.evento.conectorId,
        ocorridaEm: b.ocorridoEm,
        detalhes: {
          paisAnterior: a.pais,
          paisAtual: b.pais,
          anteriorEm: a.ocorridoEm.toISOString(),
          atualEm: b.ocorridoEm.toISOString(),
          minutos: Math.round(intervalo / MINUTO),
          ipAtual: b.evento.ip,
          aplicativo: curto(b.evento.aplicativo, 120),
          evento: b.evento.idExterno.slice(0, 255),
        },
      });
    }
    const ultimo = logins.at(-1);
    if (ultimo && (!anterior || ultimo.ocorridoEm.getTime() > anterior.ocorridoEm.getTime())) {
      atualizados.push({ contaId, ocorridoEm: ultimo.ocorridoEm, pais: ultimo.pais });
    }
  }
  return { deteccoes, ultimos: atualizados };
}

/**
 * Avalia todas as regras sobre os eventos de uma coleta. Devolve as detecções e o novo
 * "último login" das contas que tiveram login com país nesta coleta.
 */
export function avaliarDeteccoes(
  eventos: readonly EventoParaDeteccao[],
  ultimos: ReadonlyMap<string, UltimoLogin> = new Map(),
  regras: readonly RegraDeteccao[] = REGRAS_DETECCAO,
): { deteccoes: DeteccaoCalculada[]; ultimos: UltimoLogin[] } {
  const deteccoes: DeteccaoCalculada[] = [];
  let novosUltimos: UltimoLogin[] = [];
  for (const r of regras) {
    if (r.tipo === "EVENTO") deteccoes.push(...avaliarEvento(r, eventos));
    else if (r.tipo === "CONTAGEM") deteccoes.push(...avaliarContagem(r, eventos));
    else if (r.tipo === "SEQUENCIA") deteccoes.push(...avaliarSequencia(r, eventos));
    else {
      const v = avaliarViagem(r, eventos, ultimos);
      deteccoes.push(...v.deteccoes);
      novosUltimos = v.ultimos;
    }
  }
  // Mesma ocorrência vista duas vezes no lote (coletas sobrepostas): fica uma.
  const unicas = new Map(deteccoes.map((d) => [`${d.regra}|${d.chave}`, d]));
  return { deteccoes: [...unicas.values()], ultimos: novosUltimos };
}

/** Descrição de cada regra para as telas (por id). */
export const MAPA_REGRAS_DETECCAO: ReadonlyMap<string, RegraDeteccao> = new Map(REGRAS_DETECCAO.map((r) => [r.id, r]));
