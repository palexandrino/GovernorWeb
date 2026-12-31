/**
 * Catálogo versionado de métricas da ponte com o GRCWeb (M9).
 *
 * O GovernorWeb mede; quem julga é o GRCWeb (ou outro consumidor), que guarda o mapeamento
 * métrica → controle e o limiar esperado. O limiar daqui é só uma sugestão de partida.
 *
 * Regras do catálogo:
 *  - Código estável (`dominio.nome_em_ingles`). Mudar o significado de uma métrica exige código
 *    novo e versão nova do catálogo; acrescentar métrica não muda a versão.
 *  - Só agregados. Nenhuma métrica leva nome, e-mail ou identificador de pessoa: o detalhe por
 *    pessoa fica no GovernorWeb, atrás do RBAC e da trilha de auditoria (LGPD, minimização).
 *  - Métricas baseadas em constatação usam a mesma regra da tela de postura, para o número ser o
 *    mesmo nos dois lugares.
 *
 * Referências: ISO/IEC 27001:2022 (Anexo A), PCI DSS v4.0.1, CIS Controls v8.1 e LGPD. São o ponto
 * de partida do mapeamento; quem decide o controle é o consumidor. Toda métrica pode vir com
 * `indeterminado: true` quando falta dado para afirmar o valor (sem coleta, MFA desconhecido).
 */

export const VERSAO_CATALOGO = "gw-metricas-v1";

export type Unidade = "contagem" | "percentual" | "booleano";
export type Direcao = "menor_melhor" | "maior_melhor";
export type Operador = "<=" | ">=" | "=";

export interface Referencia {
  norma: "ISO/IEC 27001:2022" | "PCI DSS v4.0.1" | "CIS Controls v8.1" | "LGPD";
  item: string;
}

export interface DefinicaoMetrica {
  codigo: string;
  titulo: string;
  descricao: string;
  unidade: Unidade;
  direcao: Direcao;
  limiarSugerido: { operador: Operador; valor: number } | null;
  /** Regra de postura (constatações abertas) que a métrica conta, quando houver. */
  regra?: string;
  referencias: Referencia[];
}

const LGPD_46: Referencia = { norma: "LGPD", item: "art. 46" };

export const CATALOGO: readonly DefinicaoMetrica[] = [
  {
    codigo: "identity.admins_without_mfa",
    titulo: "Contas privilegiadas ativas sem MFA",
    descricao: "Contas habilitadas com papel privilegiado ativo e sem nenhum método de MFA registrado (constatação ADMIN_SEM_MFA). Indeterminada quando há conta privilegiada com MFA desconhecido (sem Entra ID P1). Contas do Azure DevOps ficam fora da conta de desconhecidos, porque a autenticação delas é do Entra: um admin do DevOps sem MFA aparece aqui só se a conta dele no Entra também for privilegiada. Papéis atribuídos por grupo ainda não entram.",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    regra: "ADMIN_SEM_MFA",
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.5" },
      { norma: "PCI DSS v4.0.1", item: "8.4.1" },
      { norma: "CIS Controls v8.1", item: "6.5" },
      LGPD_46,
    ],
  },
  {
    codigo: "identity.admins_without_phishing_resistant_mfa",
    titulo: "Contas privilegiadas sem MFA resistente a phishing",
    descricao: "Contas privilegiadas com MFA, mas nenhum método resistente a phishing (FIDO2, Windows Hello, certificado) (constatação ADMIN_SEM_MFA_FORTE).",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    regra: "ADMIN_SEM_MFA_FORTE",
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.5" },
      { norma: "CIS Controls v8.1", item: "6.5" },
    ],
  },
  {
    codigo: "identity.mfa_coverage",
    titulo: "Cobertura de MFA das contas de usuário",
    descricao: "Percentual de contas de usuário habilitadas com MFA registrado, entre as que têm a situação de MFA conhecida. Contas sem a informação ficam fora e aparecem no detalhe.",
    unidade: "percentual",
    direcao: "maior_melhor",
    limiarSugerido: { operador: ">=", valor: 95 },
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.5" },
      { norma: "PCI DSS v4.0.1", item: "8.4.2" },
      { norma: "CIS Controls v8.1", item: "6.3" },
      LGPD_46,
    ],
  },
  {
    codigo: "identity.privileged_accounts",
    titulo: "Contas com privilégio ativo",
    descricao: "Contas habilitadas com ao menos um papel privilegiado ativo atribuído diretamente à conta (diretório, Azure DevOps e Google; atribuição por grupo do Entra ainda não entra). Informativa: o limiar depende do tamanho da empresa.",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: null,
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.2" },
      { norma: "PCI DSS v4.0.1", item: "7.2.2" },
    ],
  },
  {
    codigo: "identity.permanent_privilege",
    titulo: "Contas com papel privilegiado permanente onde há PIM",
    descricao: "Contas com role privilegiada ativa e permanente num tenant Microsoft que já usa atribuição elegível (PIM), exceto Global Administrator (constatação PRIVILEGIO_PERMANENTE). Em tenant sem PIM, a métrica fica em zero.",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    regra: "PRIVILEGIO_PERMANENTE",
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.2" },
      { norma: "PCI DSS v4.0.1", item: "7.2.2" },
    ],
  },
  {
    codigo: "identity.orphan_accounts",
    titulo: "Contas órfãs",
    descricao: "Contas ativas de pessoas desligadas ou inativas em outro sistema (constatação CONTA_ORFA).",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    regra: "CONTA_ORFA",
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.5.18" },
      { norma: "PCI DSS v4.0.1", item: "8.2.5" },
      { norma: "CIS Controls v8.1", item: "6.2" },
      LGPD_46,
    ],
  },
  {
    codigo: "identity.inactive_accounts_90d",
    titulo: "Contas de usuário inativas há mais de 90 dias",
    descricao: "Contas de usuário habilitadas sem login há mais de 90 dias (constatação CONTA_INATIVA). O CIS sugere 45 dias; ajuste o limiar no GRCWeb se seguir o CIS.",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    regra: "CONTA_INATIVA",
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.5.18" },
      { norma: "PCI DSS v4.0.1", item: "8.2.6" },
      { norma: "CIS Controls v8.1", item: "5.3" },
    ],
  },
  {
    codigo: "identity.inactive_guests_90d",
    titulo: "Convidados sem login há mais de 90 dias",
    descricao: "Contas de convidado habilitadas sem login há mais de 90 dias (constatação CONVIDADO_ANTIGO).",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    regra: "CONVIDADO_ANTIGO",
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.5.19" },
      { norma: "ISO/IEC 27001:2022", item: "A.5.18" },
      { norma: "CIS Controls v8.1", item: "5.3" },
    ],
  },
  {
    codigo: "apps.credentials_expired",
    titulo: "Credenciais de aplicativo vencidas",
    descricao: "Segredos e certificados vencidos em aplicativos registrados (constatação CREDENCIAL_VENCIDA).",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    regra: "CREDENCIAL_VENCIDA",
    referencias: [{ norma: "ISO/IEC 27001:2022", item: "A.5.17" }],
  },
  {
    codigo: "devices.noncompliant",
    titulo: "Devices não conformes",
    descricao: "Devices habilitados marcados como não conformes pelo Entra ID ou Intune (constatação DISPOSITIVO_NAO_CONFORME).",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    regra: "DISPOSITIVO_NAO_CONFORME",
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.1" },
      { norma: "CIS Controls v8.1", item: "4.1" },
    ],
  },
  {
    codigo: "devices.unencrypted",
    titulo: "Devices sem criptografia de disco",
    descricao: "Devices habilitados sem criptografia de disco informada pelo Intune (constatação DISPOSITIVO_SEM_CRIPTOGRAFIA).",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    regra: "DISPOSITIVO_SEM_CRIPTOGRAFIA",
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.1" },
      { norma: "CIS Controls v8.1", item: "3.6" },
      LGPD_46,
    ],
  },
  {
    codigo: "posture.critical_findings",
    titulo: "Constatações críticas abertas",
    descricao: "Constatações de postura abertas com severidade crítica, de qualquer regra.",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    referencias: [{ norma: "ISO/IEC 27001:2022", item: "A.8.9" }],
  },
  {
    codigo: "threats.detections_untriaged_24h",
    titulo: "Detecções sem triagem há mais de 24 horas",
    descricao: "Detecções de ameaça de identidade (viagem impossível, força bruta, rajada de MFA, nova role privilegiada, consentimento de app com permissão alta) ainda abertas, sem reconhecimento nem falso positivo, detectadas há mais de 24 horas. Mede se os alertas estão sendo analisados no prazo.",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.5.25" },
      { norma: "PCI DSS v4.0.1", item: "10.4.3" },
      { norma: "CIS Controls v8.1", item: "8.11" },
    ],
  },
  {
    codigo: "threats.high_severity_detections_30d",
    titulo: "Detecções altas ou críticas em 30 dias",
    descricao: "Detecções de severidade alta ou crítica nos últimos 30 dias, menos as marcadas como falso positivo. Indicador de atividade, sem limiar sugerido: a tendência importa mais que o número.",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: null,
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.16" },
      { norma: "CIS Controls v8.1", item: "13.1" },
    ],
  },
  {
    codigo: "identity.high_risk_people",
    titulo: "Pessoas com risco alto ou crítico",
    descricao: "Pessoas com score de risco de 50 ou mais (privilégio, constatações de postura abertas e detecções dos últimos 30 dias). Só a contagem: quem são fica no GovernorWeb.",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: null,
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.2" },
      { norma: "ISO/IEC 27001:2022", item: "A.8.16" },
    ],
  },
  {
    codigo: "identity.privileged_role_grants_30d",
    titulo: "Roles privilegiadas concedidas em 30 dias",
    descricao: "Concessões de role privilegiada (ativa ou elegível) vistas entre uma coleta e a seguinte nos últimos 30 dias, em qualquer fonte. Pega a mudança mesmo quando a fonte não tem log de auditoria. Indicador para conferir com os pedidos de acesso aprovados.",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: null,
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.2" },
      { norma: "CIS Controls v8.1", item: "5.4" },
      { norma: "PCI DSS v4.0.1", item: "7.2.2" },
    ],
  },
  {
    codigo: "access.days_since_last_review",
    titulo: "Dias desde a última revisão de acesso concluída",
    descricao: "Dias desde o encerramento da revisão de acesso abrangente mais recente: escopo de contas privilegiadas ou de um conector inteiro, sem nenhum item sem decisão. Indeterminado enquanto nenhuma revisão assim foi encerrada. O limiar sugerido é o semestre do PCI DSS 7.2.4; ajuste ao ciclo da sua política.",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "<=", valor: 180 },
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.5.18" },
      { norma: "PCI DSS v4.0.1", item: "7.2.4" },
      { norma: "CIS Controls v8.1", item: "5.1" },
    ],
  },
  {
    codigo: "access.revocations_not_applied",
    titulo: "Revogações decididas e ainda não aplicadas",
    descricao: "Itens de revisão de acesso decididos como revogar cujo acesso a coleta mais recente ainda mostra (conta habilitada e, no escopo de privilegiadas, com alguma das roles revisadas). Vale a decisão mais recente de cada conta. O GovernorWeb não revoga: o número mostra se o processo do cliente executou a decisão. Indeterminado quando a conta revogada já não tem coleta (conector removido).",
    unidade: "contagem",
    direcao: "menor_melhor",
    limiarSugerido: { operador: "=", valor: 0 },
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.5.18" },
      { norma: "PCI DSS v4.0.1", item: "7.2.4" },
      { norma: "CIS Controls v8.1", item: "6.2" },
    ],
  },
  {
    codigo: "platform.collection_coverage",
    titulo: "Cobertura de coleta",
    descricao: "Percentual de conectores ativos (os desativados ficam fora; os nunca coletados contam) com coleta concluída nas últimas 26 horas. Abaixo de 100%, as outras métricas podem estar desatualizadas para parte do ambiente.",
    unidade: "percentual",
    direcao: "maior_melhor",
    limiarSugerido: { operador: ">=", valor: 100 },
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.16" },
      { norma: "PCI DSS v4.0.1", item: "10.7.2" },
    ],
  },
  {
    codigo: "platform.audit_chain_integrity",
    titulo: "Integridade da trilha de auditoria",
    descricao: "1 quando a trilha de auditoria bate com a última âncora registrada (a cabeça não voltou e o hash na sequência ancorada é o mesmo) e não há registros sem âncora externa há mais de 3 horas; 0 caso contrário. Reflete o que o banco informa: a prova contra quem administra o banco é a verificação com as âncoras guardadas fora dele.",
    unidade: "booleano",
    direcao: "maior_melhor",
    limiarSugerido: { operador: "=", valor: 1 },
    referencias: [
      { norma: "ISO/IEC 27001:2022", item: "A.8.15" },
      { norma: "PCI DSS v4.0.1", item: "10.3.4" },
    ],
  },
];

export const CODIGOS_METRICAS = new Set(CATALOGO.map((m) => m.codigo));
