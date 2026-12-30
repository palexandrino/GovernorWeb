/**
 * Regras de postura de identidade (M4). Funções puras: recebem o retrato da base
 * e devolvem constatações. Cada regra cita a referência de mercado que a motiva.
 */
export type Severidade = "BAIXA" | "MEDIA" | "ALTA" | "CRITICA";

export interface ContaPostura {
  id: string;
  conectorId: string;
  conectorTipo: string;
  pessoaId: string | null;
  login: string | null;
  nomeExibicao: string | null;
  tipo: string;
  habilitada: boolean | null;
  removidaEm: Date | null;
  ultimoLoginEm: Date | null;
  criadaNaOrigemEm: Date | null;
  mfaRegistrado: boolean | null;
  mfaResistentePhishing: boolean | null;
  licencas: number;
  /** Logins com sucesso por protocolo legado nos últimos 30 dias (só fontes que informam). */
  loginsLegados?: number;
  /** Matrícula e e-mail desta conta apontam para pessoas diferentes (unificação suspensa). */
  conflitoUnificacao?: boolean;
  papeis: { papelIdExterno: string; papelNome: string; atribuicao: string; privilegiado: boolean }[];
}

export interface ConstatacaoCalculada {
  regra: string;
  chave: string;
  severidade: Severidade;
  titulo: string;
  pessoaId: string | null;
  contaId: string | null;
  conectorId: string | null;
  detalhes: Record<string, string | number | boolean | null>;
}

/** Descrição e referência de cada regra, para a tela de postura e a documentação. */
export const REGRAS: Readonly<Record<string, { titulo: string; referencia: string; recomendacao: string }>> = {
  ADMIN_SEM_MFA: {
    titulo: "Administrador sem MFA",
    referencia: "CISA SCuBA MS.AAD.3.1; CIS Controls 6.5",
    recomendacao: "Exigir MFA resistente a phishing para toda role privilegiada (acesso condicional ou 2SV obrigatório).",
  },
  ADMIN_SEM_MFA_FORTE: {
    titulo: "Administrador sem MFA resistente a phishing",
    referencia: "CISA SCuBA MS.AAD.3.6; NIST SP 800-63B AAL3",
    recomendacao: "Registrar chave FIDO2, passkey ou Windows Hello e exigir força de autenticação resistente a phishing.",
  },
  GLOBAL_ADMIN_EXCESSO: {
    titulo: "Global Administrators acima do recomendado",
    referencia: "CISA SCuBA MS.AAD.7.1 (entre 2 e 8)",
    recomendacao: "Reduzir para no máximo 8 e mover tarefas do dia a dia para roles com menor privilégio.",
  },
  GLOBAL_ADMIN_MINIMO: {
    titulo: "Menos de 2 Global Administrators",
    referencia: "CISA SCuBA MS.AAD.7.1 (entre 2 e 8)",
    recomendacao: "Manter ao menos 2 (incluindo conta de emergência) para não perder a administração do tenant.",
  },
  PRIVILEGIO_PERMANENTE: {
    titulo: "Role privilegiada permanente com PIM disponível",
    referencia: "CISA SCuBA MS.AAD.7.4; Microsoft Entra PIM",
    recomendacao: "Converter a atribuição permanente em elegível, com ativação sob demanda e aprovação.",
  },
  CONTA_INATIVA: {
    titulo: "Conta habilitada sem login há mais de 90 dias",
    referencia: "CIS Controls 5.3; PCI DSS 8.2.6",
    recomendacao: "Desabilitar a conta ou confirmar a necessidade com o gestor.",
  },
  CONVIDADO_ANTIGO: {
    titulo: "Convidado sem login há mais de 90 dias",
    referencia: "CISA SCuBA MS.AAD.8; CIS Controls 5.3",
    recomendacao: "Remover o convidado ou revisar o acesso com o dono do projeto.",
  },
  CONVIDADO_PRIVILEGIADO: {
    titulo: "Convidado com role privilegiada",
    referencia: "CISA SCuBA MS.AAD.7.3",
    recomendacao: "Remover a role: contas externas não devem administrar o tenant.",
  },
  CONTA_ORFA: {
    titulo: "Conta ativa de pessoa desabilitada em outra fonte",
    referencia: "ISO 27001 A.5.18; PCI DSS 8.2.5",
    recomendacao: "Desabilitar a conta remanescente: a pessoa já perdeu o acesso em outro sistema.",
  },
  AUTENTICACAO_LEGADA: {
    titulo: "Login por autenticação legada",
    referencia: "CISA SCuBA MS.AAD.1.1; Microsoft (bloqueio de autenticação básica)",
    recomendacao: "Bloquear autenticação legada por acesso condicional e migrar o cliente para autenticação moderna.",
  },
  CONFLITO_UNIFICACAO: {
    titulo: "Conta não unificada: matrícula e e-mail indicam pessoas diferentes",
    referencia: "ISO 27001 A.5.16 (gestão de identidade); LGPD art. 6º, V (qualidade dos dados)",
    recomendacao: "Conferir a matrícula e o e-mail nas duas fontes e vincular a conta à pessoa certa manualmente.",
  },
  LICENCA_EM_CONTA_DESABILITADA: {
    titulo: "Licença atribuída a conta desabilitada",
    referencia: "Boas práticas de gestão de licenças (FinOps)",
    recomendacao: "Remover a licença para reaproveitá-la ou reduzir custo.",
  },
};

const DIA = 86_400_000;
const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";

const ativa = (c: ContaPostura) => c.habilitada === true && !c.removidaEm;
const rotulo = (c: ContaPostura) => c.login ?? c.nomeExibicao ?? c.id;

export function avaliarPostura(contas: ContaPostura[], agora = new Date()): ConstatacaoCalculada[] {
  const saida: ConstatacaoCalculada[] = [];
  const add = (regra: keyof typeof REGRAS, chave: string, severidade: Severidade, c: ContaPostura | null, detalhes: ConstatacaoCalculada["detalhes"] = {}, conectorId?: string) => {
    // eslint-disable-next-line security/detect-object-injection -- `regra` é chave tipada de REGRAS
    const base = REGRAS[regra];
    saida.push({
      regra,
      chave,
      severidade,
      titulo: c ? `${base?.titulo}: ${rotulo(c)}` : (base?.titulo ?? regra),
      pessoaId: c?.pessoaId ?? null,
      contaId: c?.id ?? null,
      conectorId: conectorId ?? c?.conectorId ?? null,
      detalhes,
    });
  };

  const ativas = contas.filter(ativa);

  for (const c of ativas) {
    const privilegiadas = c.papeis.filter((p) => p.privilegiado && p.atribuicao === "ATIVA");
    if (privilegiadas.length > 0) {
      const roles = privilegiadas.map((p) => p.papelNome).slice(0, 5).join(", ");
      if (c.mfaRegistrado === false) add("ADMIN_SEM_MFA", c.id, "CRITICA", c, { roles });
      else if (c.mfaRegistrado === true && c.mfaResistentePhishing === false) add("ADMIN_SEM_MFA_FORTE", c.id, "ALTA", c, { roles });
      if (c.tipo === "CONVIDADO") add("CONVIDADO_PRIVILEGIADO", c.id, "ALTA", c, { roles });
    }

    if (c.conflitoUnificacao) add("CONFLITO_UNIFICACAO", c.id, "MEDIA", c);

    if ((c.loginsLegados ?? 0) > 0) add("AUTENTICACAO_LEGADA", c.id, privilegiadaAtiva(c) ? "ALTA" : "MEDIA", c, { logins30Dias: c.loginsLegados ?? 0 });

    const referencia = c.ultimoLoginEm ?? c.criadaNaOrigemEm;
    const diasSemLogin = referencia ? Math.floor((agora.getTime() - referencia.getTime()) / DIA) : null;
    // Só avalia inatividade quando a fonte informa o último login (sem licença P1, o Entra não informa).
    if (c.ultimoLoginEm !== null || c.conectorTipo === "GOOGLE") {
      if (diasSemLogin !== null && diasSemLogin > 90) {
        if (c.tipo === "CONVIDADO") add("CONVIDADO_ANTIGO", c.id, "MEDIA", c, { diasSemLogin, nuncaLogou: c.ultimoLoginEm === null });
        else if (c.tipo === "USUARIO") add("CONTA_INATIVA", c.id, privilegiadaAtiva(c) ? "ALTA" : "MEDIA", c, { diasSemLogin, nuncaLogou: c.ultimoLoginEm === null });
      }
    }
  }

  // Global Admins por tenant Microsoft (contagem só das atribuições ativas e de contas habilitadas).
  const porConector = new Map<string, { tipo: string; globais: number; temElegivel: boolean }>();
  for (const c of contas) {
    const atual = porConector.get(c.conectorId) ?? { tipo: c.conectorTipo, globais: 0, temElegivel: false };
    if (ativa(c) && c.papeis.some((p) => p.papelIdExterno === GLOBAL_ADMIN && p.atribuicao === "ATIVA")) atual.globais++;
    if (c.papeis.some((p) => p.atribuicao === "ELEGIVEL")) atual.temElegivel = true;
    porConector.set(c.conectorId, atual);
  }
  for (const [conectorId, info] of porConector) {
    if (info.tipo !== "MICROSOFT") continue;
    if (info.globais > 8) add("GLOBAL_ADMIN_EXCESSO", conectorId, "ALTA", null, { quantidade: info.globais }, conectorId);
    else if (info.globais < 2) add("GLOBAL_ADMIN_MINIMO", conectorId, "MEDIA", null, { quantidade: info.globais }, conectorId);
    if (info.temElegivel) {
      for (const c of ativas.filter((x) => x.conectorId === conectorId)) {
        const permanentes = c.papeis.filter((p) => p.privilegiado && p.atribuicao === "ATIVA" && p.papelIdExterno !== GLOBAL_ADMIN);
        if (permanentes.length) add("PRIVILEGIO_PERMANENTE", c.id, "MEDIA", c, { roles: permanentes.map((p) => p.papelNome).slice(0, 5).join(", ") });
      }
    }
  }

  // Contas órfãs: a mesma pessoa está desabilitada (ou removida) numa fonte e ativa em outra.
  const porPessoa = new Map<string, ContaPostura[]>();
  for (const c of contas) {
    if (!c.pessoaId || (c.tipo !== "USUARIO" && c.tipo !== "CONVIDADO")) continue;
    porPessoa.set(c.pessoaId, [...(porPessoa.get(c.pessoaId) ?? []), c]);
  }
  for (const lista of porPessoa.values()) {
    const desativadas = lista.filter((c) => c.habilitada === false || c.removidaEm);
    if (desativadas.length === 0) continue;
    for (const c of lista.filter(ativa)) {
      if (desativadas.some((d) => d.conectorId !== c.conectorId)) {
        add("CONTA_ORFA", c.id, privilegiadaAtiva(c) ? "CRITICA" : "ALTA", c, {
          desabilitadaEm: desativadas.map((d) => d.conectorTipo).join(", "),
        });
      }
    }
  }

  for (const c of contas) {
    if (c.habilitada === false && !c.removidaEm && c.licencas > 0) add("LICENCA_EM_CONTA_DESABILITADA", c.id, "BAIXA", c, { licencas: c.licencas });
  }

  return saida;
}

function privilegiadaAtiva(c: ContaPostura): boolean {
  return c.papeis.some((p) => p.privilegiado && p.atribuicao === "ATIVA");
}
