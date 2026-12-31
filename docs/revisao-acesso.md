# Revisão de acesso

Campanhas para confirmar quem continua com acesso. A decisão fica registrada como evidência (ISO/IEC 27001 A.5.18, PCI DSS 7.2.4, LGPD art. 46) e a revogação é conferida nas coletas seguintes. O GovernorWeb **não revoga nada**: ele aponta, registra e mostra se o processo do cliente executou.

## Fluxo

1. **Abrir.** Um ADMIN escolhe o nome, o prazo (até 180 dias) e o escopo:

   | Escopo | Contas incluídas |
   | --- | --- |
   | Contas com role privilegiada | Qualquer role privilegiada, ativa ou elegível, em qualquer fonte (inclusive as herdadas de grupo do Entra no Azure DevOps) |
   | Convidados | Contas do tipo convidado (B2B e externos) |
   | Todas as contas de um conector | Todo o tenant, domínio ou organização do DevOps escolhido |
   | Contas sem login há 90 dias | Usuários e convidados habilitados sem login (ou sem registro de login) há mais de 90 dias |

   Contas removidas da fonte ficam de fora. Um escopo vazio ou com mais de 5000 contas é recusado (divida por conector).

2. **Foto.** Ao abrir, o próprio banco (`revisao_abrir`) cria a campanha e grava, para cada conta, a fonte, o login, o tipo, se está habilitada, o MFA, o último login, o vínculo de pessoa e as roles privilegiadas daquele momento (até 30 por conta, com id e escopo inteiros; acima disso a foto marca que foi cortada). A web não monta nem insere os itens. A foto não muda depois, mesmo que a conta mude ou seja apagada: é ela que o auditor confere.

3. **Decidir.** Para cada item, o ADMIN escolhe **Manter** ou **Revogar**. Revogar exige o motivo (o que tirar e por quê), que é o que o dono do sistema vai executar. A decisão pode ser trocada até o encerramento; cada troca vai para a trilha.

4. **Executar fora.** Quem revoga é o processo do cliente (chamado, IAM, dono do sistema). Depois da coleta seguinte, a tela mostra:
   - **Revogação aplicada:** a conta foi removida da fonte ou desabilitada; no escopo de privilegiadas, basta não ter mais as roles da foto (trocar a ativa pela elegível não conta como revogação; com a foto cortada, só vale sem nenhuma role privilegiada).
   - **Acesso ainda existe:** a coleta mais recente ainda mostra o acesso.
   - **Sem coleta da conta:** a conta já não existe no GovernorWeb (o conector foi removido); não dá para afirmar nada.

5. **Encerrar.** O ADMIN encerra (`revisao_encerrar`): as decisões ficam definitivas e o que estava pendente vira **sem decisão**, à vista do auditor.

6. **Exportar.** Qualquer membro baixa o CSV da campanha (foto, decisão, quem decidiu, quando e o motivo), com proteção contra injeção de fórmula. A exportação vai para a trilha.

## Regras que o banco impõe

| Regra | Como |
| --- | --- |
| Só ADMIN abre e encerra | Funções `SECURITY DEFINER` que conferem `app_eh_admin()` |
| A foto sai do banco | A web não tem `INSERT` em `revisao_acesso` nem em `revisao_item` |
| Decisão em nome próprio | Policy e trigger exigem `decidida_por` igual ao operador da sessão; a data é carimbada pelo banco |
| **Ninguém revisa o próprio acesso** | O trigger reconhece as contas do operador pela **identidade forte** (a conta do tenant cujo id é o do login dele: oid do Entra ou sub do Google) e pelo **e-mail normalizado** (sem espaços, minúsculas, NFKC). Recusa a decisão sobre essas contas e sobre qualquer conta da mesma pessoa, pelo vínculo atual **ou** pelo vínculo da foto: tirar o vínculo e pôr de volta no meio da campanha não abre brecha |
| Só ADMIN muda o vínculo de pessoa | Policy restritiva em `conta` para a web (antes só a rota barrava o LEITOR) |
| Campanha encerrada é imutável | O trigger recusa decisão em campanha encerrada; "sem decisão" só pelo encerramento, que trava os itens: uma decisão que chega durante o encerramento espera e encontra a campanha encerrada |
| A foto não é reescrita | A web só tem `UPDATE` nas colunas da decisão (`decisao`, `justificativa`, `decidida_por`) |
| O LEITOR é o auditor | Lê campanhas, itens e exporta; não decide |
| O coletor não participa | Nenhum privilégio nas tabelas nem nas funções |

## Trilha de auditoria

`REVISAO_ABERTA` (escopo, itens, prazo), `REVISAO_DECIDIDA` (de, para, se houve motivo e o SHA-256 do motivo; o texto não vai para a trilha, porque pode citar a pessoa, mas o hash permite conferir que ele não foi trocado no banco), `REVISAO_ENCERRADA` (quantos ficaram sem decisão) e `EXPORTACAO_GERADA` (alvo `revisao_acesso`).

## Métricas para o GRCWeb

| Código | Limiar sugerido | Referências |
| --- | --- | --- |
| `access.days_since_last_review` | `<= 180` (o semestre do PCI DSS 7.2.4; ajuste à sua política) | ISO A.5.18 · PCI 7.2.4 · CIS 5.1 |
| `access.revocations_not_applied` | `= 0` | ISO A.5.18 · PCI 7.2.4 · CIS 6.2 |

- **Periodicidade:** só conta campanha encerrada de escopo abrangente (contas privilegiadas ou um conector inteiro) e **sem nenhum item "sem decisão"**: abrir e encerrar uma campanha vazia não zera o relógio. O detalhe traz o escopo e o número de itens. Indeterminada até a primeira revisão assim.
- **Revogações:** vale a decisão mais recente de cada conta (uma revogação antiga superada por "manter" numa campanha nova não conta), com a mesma conferência da tela. Fica indeterminada se alguma conta revogada já não tem coleta.

## LGPD

A campanha guarda login, nome, o acesso e a data do último login das contas revisadas: dado pessoal tratado para cumprir obrigação de controle de acesso (evidência de auditoria). Fica visível a todos os membros da organização, como a Pessoa 360. Não há evento de atividade (IP, país, aplicativo). Os itens são apagados com a organização; a retenção própria das campanhas está no backlog.

## Limites conhecidos

- A decisão é do ADMIN da organização. Revisor designado por campanha (o gestor da área) está no backlog.
- A conferência da revogação depende da coleta seguinte; com o conector parado, a tela mostra "acesso ainda existe".
- A segregação reconhece o operador pela conta do mesmo tenant em que ele entra no painel e pelo e-mail. Uma conta dele em outra fonte, sem e-mail igual e sem vínculo de pessoa, não é reconhecida.
- O prazo é só aviso: depois dele ainda dá para decidir, e a campanha aparece como "prazo vencido".
- A tela mostra até 2000 itens por filtro; a exportação traz todos.
