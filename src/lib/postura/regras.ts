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
  CONTA_SEM_IDENTIDADE_ENTRA: {
    titulo: "Conta do Azure DevOps sem identidade no Entra",
    referencia: "ISO 27001 A.5.18; PCI DSS 8.2.5",
    recomendacao: "A conta aponta para um usuário que não existe mais no Entra (provavelmente apagado): remova-a da organização do DevOps ou vincule à pessoa certa.",
  },
  GRUPO_ADMIN_NAO_EXPANDIDO: {
    titulo: "Grupo do Entra em grupo de admin do DevOps sem membros lidos",
    referencia: "CIS Controls 5.4; ISO 27001 A.8.2",
    recomendacao: "Confira os membros desse grupo no Entra: quem está nele é admin do DevOps. Se o tenant tem mais de 500 grupos, o conector pode não ter lido os membros.",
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
  CREDENCIAL_VENCIDA: {
    titulo: "Credencial de aplicativo vencida",
    referencia: "Microsoft Entra: práticas recomendadas de credenciais de aplicativos; CIS Controls 5.3",
    recomendacao: "Remover a credencial vencida e, se o aplicativo ainda é usado, emitir outra (preferencialmente certificado ou identidade federada).",
  },
  CREDENCIAL_VENCENDO: {
    titulo: "Credencial de aplicativo vence em até 30 dias",
    referencia: "ISO 27001 A.8.24 (uso de criptografia: gestão de chaves); CIS Controls 5.3",
    recomendacao: "Planejar a rotação antes do vencimento para não parar a integração.",
  },
  SEGREDO_VALIDADE_LONGA: {
    titulo: "Segredo de aplicativo com validade acima de 12 meses",
    referencia: "Microsoft Entra: recomendação de segredos com validade curta; CISA SCuBA MS.AAD (credenciais de aplicativos)",
    recomendacao: "Trocar por certificado ou identidade federada (workload identity federation); se o segredo for inevitável, validade de no máximo 12 meses.",
  },
  APLICATIVO_SEM_DONO: {
    titulo: "Aplicativo com credencial e sem dono",
    referencia: "CISA SCuBA MS.AAD (governança de aplicativos); ISO 27001 A.5.9 (inventário com dono)",
    recomendacao: "Definir ao menos dois donos responsáveis pelo aplicativo e pela rotação das credenciais.",
  },
  DISPOSITIVO_SEM_CRIPTOGRAFIA: {
    titulo: "Device sem criptografia de disco",
    referencia: "CIS Controls 3.6; PCI DSS 4.0 req. 3.5; ISO 27001 A.8.1",
    recomendacao: "Exigir BitLocker, FileVault ou criptografia do sistema por política de conformidade.",
  },
  DISPOSITIVO_NAO_CONFORME: {
    titulo: "Device fora de conformidade",
    referencia: "CISA SCuBA MS.AAD.3.7 (exigir device em conformidade); CIS Controls 4.1",
    recomendacao: "Corrigir o device ou bloquear o acesso por acesso condicional até voltar à conformidade.",
  },
  DISPOSITIVO_SEM_CONTATO: {
    titulo: "Device gerenciado sem contato há mais de 30 dias",
    referencia: "CIS Controls 1.1 (inventário atualizado)",
    recomendacao: "Confirmar se o aparelho ainda existe; retirar do inventário e revogar o acesso dos que foram perdidos ou devolvidos.",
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

/** Fontes cuja desativação significa que a pessoa saiu (o AD local entra aqui com o coletor on-premises). */
const FONTES_DE_IDENTIDADE = new Set(["MICROSOFT", "GOOGLE", "AD_ONPREM"]);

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
    // Google e Azure DevOps sempre informam o último acesso: nulo ali é "nunca entrou" (licença parada).
    if (c.ultimoLoginEm !== null || c.conectorTipo === "GOOGLE" || c.conectorTipo === "AZURE_DEVOPS") {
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
    // Só fontes de identidade dizem que a pessoa saiu. Licença pendente, vencida ou remoção no
    // Azure DevOps é rotina da ferramenta, não desligamento: não marca as outras contas como órfãs.
    const desativadas = lista.filter((c) => FONTES_DE_IDENTIDADE.has(c.conectorTipo) && (c.habilitada === false || c.removidaEm));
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


// ─── Aplicativos e devices (Fase 1b, issues #18 e #19) ─────────────────────────

export interface AplicativoPostura {
  id: string;
  conectorId: string;
  nome: string;
  tipo: string;
  donos: string[];
  /** idExterno é o id da credencial na origem (keyId): estável entre coletas, ao contrário do id interno. */
  credenciais: { idExterno: string; tipo: string; nome: string | null; inicio: Date | null; fim: Date | null }[];
}

export interface DispositivoPostura {
  id: string;
  conectorId: string;
  nome: string | null;
  gerenciado: boolean | null;
  habilitado: boolean | null;
  criptografado: boolean | null;
  conformidade: string;
  ultimoContatoEm: Date | null;
  /** Primeira conta ligada ao device (e a pessoa dela), para a constatação apontar alguém. */
  contaId: string | null;
  pessoaId: string | null;
}

const DIA_MS = 86_400_000;

function constatacao(regra: string, chave: string, severidade: Severidade, sufixo: string, conectorId: string, detalhes: ConstatacaoCalculada["detalhes"], conta?: { contaId: string | null; pessoaId: string | null }): ConstatacaoCalculada {
  const base = new Map(Object.entries(REGRAS)).get(regra);
  return { regra, chave, severidade, titulo: `${base?.titulo ?? regra}: ${sufixo}`, pessoaId: conta?.pessoaId ?? null, contaId: conta?.contaId ?? null, conectorId, detalhes };
}

/** Regras sobre credenciais de aplicativos e devices. Funções puras, como avaliarPostura. */
export function avaliarRecursos(aplicativos: AplicativoPostura[], dispositivos: DispositivoPostura[], agora = new Date()): ConstatacaoCalculada[] {
  const saida: ConstatacaoCalculada[] = [];
  const t = agora.getTime();

  for (const a of aplicativos) {
    const validas = a.credenciais.filter((c) => !c.fim || c.fim.getTime() > t);
    for (const c of a.credenciais) {
      const chave = `${a.id}:${c.idExterno}`;
      const rotuloCred = `${a.nome}${c.nome ? ` (${c.nome})` : ""}`;
      const detalhes = { tipo: c.tipo, fim: c.fim?.toISOString() ?? null };
      if (c.fim && c.fim.getTime() <= t) {
        // Vencida sem outra válida: a integração provavelmente parou.
        saida.push(constatacao("CREDENCIAL_VENCIDA", chave, validas.length === 0 ? "ALTA" : "BAIXA", rotuloCred, a.conectorId, detalhes));
      } else if (c.fim && c.fim.getTime() - t <= 30 * DIA_MS) {
        saida.push(constatacao("CREDENCIAL_VENCENDO", chave, "MEDIA", rotuloCred, a.conectorId, detalhes));
      }
      if (c.tipo === "SEGREDO" && c.inicio && c.fim && c.fim.getTime() > t && c.fim.getTime() - c.inicio.getTime() > 366 * DIA_MS) {
        saida.push(constatacao("SEGREDO_VALIDADE_LONGA", chave, "MEDIA", rotuloCred, a.conectorId, { ...detalhes, validadeDias: Math.round((c.fim.getTime() - c.inicio.getTime()) / DIA_MS) }));
      }
    }
    if (a.tipo === "REGISTRO" && a.donos.length === 0 && validas.length > 0) {
      saida.push(constatacao("APLICATIVO_SEM_DONO", a.id, "MEDIA", a.nome, a.conectorId, { credenciaisValidas: validas.length }));
    }
  }

  for (const d of dispositivos) {
    if (d.habilitado === false) continue;
    const rotuloDisp = d.nome ?? d.id;
    const conta = { contaId: d.contaId, pessoaId: d.pessoaId };
    if (d.criptografado === false) saida.push(constatacao("DISPOSITIVO_SEM_CRIPTOGRAFIA", d.id, "ALTA", rotuloDisp, d.conectorId, {}, conta));
    if (d.conformidade === "NAO_CONFORME") saida.push(constatacao("DISPOSITIVO_NAO_CONFORME", d.id, "MEDIA", rotuloDisp, d.conectorId, {}, conta));
    if (d.gerenciado && d.ultimoContatoEm && t - d.ultimoContatoEm.getTime() > 30 * DIA_MS) {
      saida.push(constatacao("DISPOSITIVO_SEM_CONTATO", d.id, "BAIXA", rotuloDisp, d.conectorId, { ultimoContato: d.ultimoContatoEm.toISOString() }, conta));
    }
  }
  return saida;
}
