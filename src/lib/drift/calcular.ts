/**
 * Drift entre coletas (M8): compara o estado anterior de um conector com o snapshot novo e diz o
 * que mudou. Função pura; o coletor captura o estado antes de gravar o snapshot (capturar.ts) e
 * grava o resultado depois (gravar.ts).
 *
 * Cuidados para não gerar ruído:
 * - a primeira coleta de um conector é só a linha de base (quem chama passa `linhaDeBase`);
 * - MFA só é comparado quando os dois lados são conhecidos (o relatório pode faltar numa coleta);
 * - se a coleta nova não trouxe nenhuma role mas a anterior tinha, as remoções são ignoradas
 *   (falha de permissão ou de leitura parece "todo mundo perdeu a role");
 * - tipo de atribuição que a coleta não leu (snapshot.atribuicoesNaoLidas) não é comparado;
 * - ativação do PIM não é concessão (o conector do Entra marca `ativacaoPim`);
 * - credenciais só são comparadas quando a coleta leu os aplicativos, e o primeiro tipo de
 *   aplicativo lido (ex.: service principals depois da permissão) é linha de base daquele tipo.
 */
import type { Snapshot } from "@/lib/coleta/tipos";
import type { Severidade } from "@/lib/postura/regras";

export type TipoMudanca = "PRIVILEGIO_CONCEDIDO" | "PRIVILEGIO_REMOVIDO" | "MFA_REMOVIDO" | "CONTA_REATIVADA" | "CONTA_CRIADA" | "CREDENCIAL_ADICIONADA";

export const SEVERIDADE_MUDANCA: Readonly<Record<TipoMudanca, Severidade>> = {
  PRIVILEGIO_CONCEDIDO: "ALTA",
  MFA_REMOVIDO: "ALTA",
  CONTA_REATIVADA: "MEDIA",
  CREDENCIAL_ADICIONADA: "MEDIA",
  CONTA_CRIADA: "BAIXA",
  PRIVILEGIO_REMOVIDO: "BAIXA",
};

export const ROTULO_MUDANCA: Readonly<Record<TipoMudanca, string>> = {
  PRIVILEGIO_CONCEDIDO: "Role privilegiada concedida",
  PRIVILEGIO_REMOVIDO: "Role privilegiada removida",
  MFA_REMOVIDO: "MFA removido",
  CONTA_REATIVADA: "Conta reativada",
  CONTA_CRIADA: "Conta criada",
  CREDENCIAL_ADICIONADA: "Credencial nova em aplicativo",
};

export const TIPOS_MUDANCA = Object.keys(SEVERIDADE_MUDANCA) as TipoMudanca[];
const MAPA_SEVERIDADE = new Map(Object.entries(SEVERIDADE_MUDANCA) as [TipoMudanca, Severidade][]);

export interface ContaAnterior {
  habilitada: boolean | null;
  mfaRegistrado: boolean | null;
  removida: boolean;
}

export interface PapelAnterior {
  contaIdExterno: string;
  papelIdExterno: string;
  papelNome: string;
  escopo: string;
  atribuicao: string;
}

export interface EstadoAnterior {
  contas: ReadonlyMap<string, ContaAnterior>;
  /** Só as roles privilegiadas. */
  papeis: readonly PapelAnterior[];
  /** Aplicativo (id externo) → ids externos das credenciais. */
  credenciais: ReadonlyMap<string, ReadonlySet<string>>;
  /** Tipos de aplicativo que já existiam no conector (base do primeiro tipo lido). */
  tiposAplicativo: ReadonlySet<string>;
}

export interface MudancaCalculada {
  tipo: TipoMudanca;
  severidade: Severidade;
  /** Referência estável dentro do conector (vira parte da chave com o id da coleta). */
  referencia: string;
  contaIdExterno: string | null;
  aplicativoIdExterno: string | null;
  titulo: string;
  detalhes: Record<string, string | boolean | null>;
}

/**
 * Id da role para comparar. O Super Admin do Google chega como roleId (atribuições lidas) ou como
 * "super-admin" (só pelo isAdmin, quando as atribuições faltam); os dois são a mesma role.
 */
const SUPER_ADMIN_GOOGLE = new Set(["super-admin", "_SEED_ADMIN_ROLE", "Super Admin"]);
const idPapel = (p: { papelIdExterno: string; papelNome: string }) =>
  SUPER_ADMIN_GOOGLE.has(p.papelIdExterno) || SUPER_ADMIN_GOOGLE.has(p.papelNome) ? "super-admin" : p.papelIdExterno;
const chavePapel = (p: { contaIdExterno: string; papelIdExterno: string; papelNome: string; escopo: string; atribuicao: string }) =>
  `${p.contaIdExterno}|${idPapel(p)}|${p.escopo}|${p.atribuicao}`;
const curto = (v: string | null | undefined, n = 200): string | null => (v ? [...v].slice(0, n).join("") : null);

export function calcularMudancas(anterior: EstadoAnterior, snapshot: Snapshot, opcoes: { linhaDeBase: boolean }): MudancaCalculada[] {
  if (opcoes.linhaDeBase) return [];
  const saida: MudancaCalculada[] = [];
  const nomeDe = new Map(snapshot.contas.map((c) => [c.idExterno, c.login ?? c.nomeExibicao ?? c.idExterno]));
  const nome = (id: string) => curto(nomeDe.get(id) ?? id, 120) ?? "conta";
  const add = (m: Omit<MudancaCalculada, "severidade">) => saida.push({ ...m, severidade: MAPA_SEVERIDADE.get(m.tipo) ?? "BAIXA" });

  // Contas
  for (const c of snapshot.contas) {
    const antes = anterior.contas.get(c.idExterno);
    if (!antes) {
      add({ tipo: "CONTA_CRIADA", referencia: `conta:${c.idExterno}`, contaIdExterno: c.idExterno, aplicativoIdExterno: null, titulo: `${ROTULO_MUDANCA.CONTA_CRIADA}: ${nome(c.idExterno)}`, detalhes: { tipoConta: c.tipo, habilitada: c.habilitada } });
      continue;
    }
    if (antes.habilitada === false && c.habilitada === true) {
      add({ tipo: "CONTA_REATIVADA", referencia: `reativada:${c.idExterno}`, contaIdExterno: c.idExterno, aplicativoIdExterno: null, titulo: `${ROTULO_MUDANCA.CONTA_REATIVADA}: ${nome(c.idExterno)}`, detalhes: {} });
    }
    if (antes.mfaRegistrado === true && c.mfaRegistrado === false) {
      add({ tipo: "MFA_REMOVIDO", referencia: `mfa:${c.idExterno}`, contaIdExterno: c.idExterno, aplicativoIdExterno: null, titulo: `${ROTULO_MUDANCA.MFA_REMOVIDO}: ${nome(c.idExterno)}`, detalhes: {} });
    }
  }

  // Roles privilegiadas
  const naoLidas = new Set<string>(snapshot.atribuicoesNaoLidas ?? []);
  const novos = snapshot.papeis.filter((p) => p.privilegiado && !naoLidas.has(p.atribuicao));
  const antes = new Map(anterior.papeis.filter((p) => !naoLidas.has(p.atribuicao)).map((p) => [chavePapel(p), p]));
  const depois = new Map(novos.map((p) => [chavePapel(p), p]));
  // Ativação do PIM: a role ativa aparece (e depois some) enquanto a elegibilidade continua. A
  // concessão foi a elegibilidade, já registrada quando surgiu; cada ativação não é concessão nova.
  // Quando o conector informa (`ativacaoPim`), vale o que ele disse: a atribuição ativa permanente
  // dada a quem já é elegível (técnica de persistência) aparece. Sem a informação, conta como
  // ativação a ativa com elegibilidade igual na mesma coleta.
  const triplo = (p: { contaIdExterno: string; papelIdExterno: string; papelNome: string; escopo: string }) => `${p.contaIdExterno}|${idPapel(p)}|${p.escopo}`;
  const elegiveisAgora = new Set(snapshot.papeis.filter((p) => p.privilegiado && p.atribuicao === "ELEGIVEL").map(triplo));
  const ativacaoPim = (p: { atribuicao: string; contaIdExterno: string; papelIdExterno: string; papelNome: string; escopo: string; ativacaoPim?: boolean }) =>
    p.atribuicao === "ATIVA" && (p.ativacaoPim ?? elegiveisAgora.has(triplo(p)));
  for (const [k, p] of depois) {
    if (antes.has(k) || ativacaoPim(p)) continue;
    add({
      tipo: "PRIVILEGIO_CONCEDIDO",
      referencia: `papel+:${k}`,
      contaIdExterno: p.contaIdExterno,
      aplicativoIdExterno: null,
      titulo: `${ROTULO_MUDANCA.PRIVILEGIO_CONCEDIDO}: ${curto(p.papelNome, 120)} para ${nome(p.contaIdExterno)}`,
      detalhes: { papel: curto(p.papelNome, 200), escopo: curto(p.escopo, 300), atribuicao: p.atribuicao },
    });
  }
  // Sem nenhuma role na coleta nova e com roles na anterior: provável falha de leitura, não remoção.
  const leituraDePapeisSuspeita = snapshot.papeis.length === 0 && anterior.papeis.length > 0;
  if (!leituraDePapeisSuspeita) {
    const contasNoSnapshot = new Set(snapshot.contas.map((c) => c.idExterno));
    for (const [k, p] of antes) {
      // Conta que saiu da coleta já aparece como removida no Identity 360; não repete aqui.
      if (depois.has(k) || !contasNoSnapshot.has(p.contaIdExterno) || ativacaoPim(p)) continue;
      add({
        tipo: "PRIVILEGIO_REMOVIDO",
        referencia: `papel-:${k}`,
        contaIdExterno: p.contaIdExterno,
        aplicativoIdExterno: null,
        titulo: `${ROTULO_MUDANCA.PRIVILEGIO_REMOVIDO}: ${curto(p.papelNome, 120)} de ${nome(p.contaIdExterno)}`,
        detalhes: { papel: curto(p.papelNome, 200), escopo: curto(p.escopo, 300), atribuicao: p.atribuicao },
      });
    }
  }

  // Credenciais de aplicativos (só quando a coleta leu os aplicativos)
  if (snapshot.aplicativos) {
    for (const app of snapshot.aplicativos) {
      // Primeiro tipo de aplicativo lido no conector: linha de base daquele tipo.
      if (!anterior.tiposAplicativo.has(app.tipo)) continue;
      const conhecidas = anterior.credenciais.get(app.idExterno);
      for (const cred of app.credenciais) {
        if (conhecidas?.has(cred.idExterno)) continue;
        add({
          tipo: "CREDENCIAL_ADICIONADA",
          referencia: `cred:${app.idExterno}|${cred.idExterno}`,
          contaIdExterno: null,
          aplicativoIdExterno: app.idExterno,
          titulo: `${ROTULO_MUDANCA.CREDENCIAL_ADICIONADA}: ${curto(app.nome, 120)}`,
          // Só metadados da credencial: nunca o valor (que o coletor nem recebe).
          detalhes: { tipoCredencial: cred.tipo, nomeCredencial: curto(cred.nome, 120), aplicativoNovo: conhecidas === undefined, expiraEm: cred.fim ? cred.fim.toISOString() : null },
        });
      }
    }
  }
  return saida;
}

/** Role do DevOps derivada de grupo do Entra (ver gravar.ts, capturarPapeisDerivados). */
export interface PapelDerivado {
  conectorId: string;
  contaIdExterno: string;
  nomeConta: string;
  /** Id da role sem a marca do grupo: estar no grupo A ou no B dá a mesma role. */
  papelBase: string;
  papelNome: string;
  escopo: string;
}

/**
 * Drift das roles derivadas de grupos do Entra, por conector do DevOps. Sem nenhuma derivada
 * antes, é a primeira derivação (linha de base). Entrar num grupo do Entra aninhado em Project
 * Collection Administrators aparece aqui como concessão.
 */
export function calcularMudancasDerivadas(antes: readonly PapelDerivado[], depois: readonly PapelDerivado[]): Map<string, MudancaCalculada[]> {
  const saida = new Map<string, MudancaCalculada[]>();
  if (antes.length === 0) return saida;
  const chave = (p: PapelDerivado) => `${p.conectorId}|${p.contaIdExterno}|${p.papelBase}|${p.escopo}`;
  const mapaAntes = new Map(antes.map((p) => [chave(p), p]));
  const mapaDepois = new Map(depois.map((p) => [chave(p), p]));
  const add = (p: PapelDerivado, tipo: "PRIVILEGIO_CONCEDIDO" | "PRIVILEGIO_REMOVIDO") => {
    const lista = saida.get(p.conectorId) ?? [];
    const concedido = tipo === "PRIVILEGIO_CONCEDIDO";
    lista.push({
      tipo,
      severidade: MAPA_SEVERIDADE.get(tipo) ?? "BAIXA",
      referencia: `${concedido ? "derivado+" : "derivado-"}:${p.contaIdExterno}|${p.papelBase}|${p.escopo}`,
      contaIdExterno: p.contaIdExterno,
      aplicativoIdExterno: null,
      titulo: `${concedido ? ROTULO_MUDANCA.PRIVILEGIO_CONCEDIDO : ROTULO_MUDANCA.PRIVILEGIO_REMOVIDO}: ${curto(p.papelNome, 160)} ${concedido ? "para" : "de"} ${curto(p.nomeConta, 120)}`,
      detalhes: { papel: curto(p.papelNome, 200), escopo: curto(p.escopo, 300), atribuicao: "ATIVA", viaGrupoEntra: true },
    });
    saida.set(p.conectorId, lista);
  };
  for (const [k, p] of mapaDepois) if (!mapaAntes.has(k)) add(p, "PRIVILEGIO_CONCEDIDO");
  for (const [k, p] of mapaAntes) if (!mapaDepois.has(k)) add(p, "PRIVILEGIO_REMOVIDO");
  return saida;
}
