# Mudanças entre coletas (drift)

A cada coleta, o coletor compara o que acabou de ler com o que estava gravado da coleta anterior do mesmo conector. O que mudou e importa para a segurança vira um registro na tela **Mudanças**, com data, conector e conta ou aplicativo. É a resposta para "o que mudou desde ontem?", sem depender do log de auditoria do provedor (que pode estar desligado, atrasado ou fora da retenção).

## Como funciona

1. Dentro da transação da coleta, antes de gravar o novo snapshot, o coletor lê o estado anterior do conector: contas (habilitada e MFA), roles privilegiadas e credenciais de aplicativos.
2. Uma função pura (`src/lib/drift/calcular.ts`) compara os dois lados e devolve a lista de mudanças. Nada é lido da timeline.
3. As mudanças são gravadas na tabela `mudanca`, na mesma transação. Se a coleta falhar, não sobra mudança órfã.
4. As de severidade igual ou maior que a mínima configurada vão para a fila de alertas na mesma transação ([alertas.md](alertas.md)).

A **primeira coleta** de um conector é a linha de base: nada vira mudança, senão um tenant novo geraria uma enxurrada de "conta criada" e "role concedida".

## Tipos

| Tipo | Severidade | Quando |
| --- | --- | --- |
| `PRIVILEGIO_CONCEDIDO` | Alta | Uma conta ganhou role privilegiada (Entra, Google ou Azure DevOps), ativa ou elegível |
| `MFA_REMOVIDO` | Alta | Uma conta que tinha MFA registrado passou a não ter |
| `CONTA_REATIVADA` | Média | Uma conta desabilitada voltou a ficar habilitada |
| `CREDENCIAL_ADICIONADA` | Média | Segredo ou certificado novo num aplicativo (ou aplicativo novo já com credencial) |
| `CONTA_CRIADA` | Baixa | Conta nova no provedor |
| `PRIVILEGIO_REMOVIDO` | Baixa | Uma conta perdeu role privilegiada |

### Cuidados contra falso positivo

- **MFA** só é comparado quando os dois lados são conhecidos. Um provedor que deixou de informar o MFA (permissão retirada, por exemplo) não vira "MFA removido" para todo mundo.
- **Ativação do PIM** não é concessão. O conector do Entra lê quais atribuições ativas são ativações (`assignmentType` Activated) e só essas são ignoradas: uma atribuição ativa permanente dada a quem já é elegível (técnica de persistência) aparece como concessão. Sem Entra ID P2 essa leitura falta, e vale a regra aproximada (ativa com elegibilidade igual na mesma coleta é ativação).
- **Fonte de roles que falhou** (elegíveis do PIM sem licença, atribuições do Google sem permissão) não é comparada, e as roles dela ficam gravadas como estavam. Uma falha de leitura não vira "todo mundo perdeu a role" nem, na volta, "todo mundo ganhou". O Super Admin do Google é a mesma role venha pelo id ou pelo campo `isAdmin`.
- **Roles do Azure DevOps herdadas de grupo do Entra** são comparadas antes e depois da derivação: entrar num grupo do Entra aninhado em Project Collection Administrators aparece como concessão. A primeira derivação é linha de base.
- **Primeiro tipo de aplicativo lido** (por exemplo, service principals depois de conceder a permissão) é linha de base daquele tipo: as credenciais que já existiam não viram "credencial nova".
- **Remoção de role** não é registrada quando a coleta atual veio sem nenhuma role e a anterior tinha: isso costuma ser leitura parcial, não 30 remoções de uma vez. Conta que sumiu do snapshot também não gera remoção.
- **Credenciais** só são comparadas quando a coleta leu aplicativos.
- No máximo 1000 mudanças por coleta, priorizadas por severidade. O excedente aparece no resumo da coleta (`mudancasDescartadas`).
- Os detalhes são encolhidos para caber no limite do banco: texto externo grande não derruba a coleta.

## Quem vê o quê

- Todos os membros da organização veem a tela Mudanças e o card da Pessoa 360. O conteúdo é o mesmo da Pessoa 360 e dos Aplicativos (roles, MFA, credenciais), que já são visíveis a todos os membros. Não há evento de login, IP nem país.
- O coletor só insere (grant por coluna, com o id gerado por ele) e não lê a tabela.
- A web só lê. Ninguém altera uma mudança registrada.
- A retenção da timeline também apaga as mudanças antigas.

## Métrica para o GRCWeb

`identity.privileged_role_grants_30d`: roles privilegiadas concedidas nos últimos 30 dias (ISO 27001 A.8.2, CIS 5.4, PCI DSS 7.2.2). Serve de evidência de que concessões de privilégio são acompanhadas, e o valor alto pede revisão de acesso.

## Limites conhecidos

- A comparação é entre coletas. Uma role concedida e retirada entre duas coletas não aparece aqui (aparece na timeline, se o log de auditoria do provedor registrar).
- Remoção de uma atribuição ativa permanente enquanto a elegibilidade continua não aparece (parece o fim de uma ativação). É de severidade baixa e fica na Pessoa 360.
- MFA removido na mesma coleta em que o relatório de MFA voltou a funcionar (desconhecido → sem MFA) não vira mudança; a postura mostra a conta sem MFA.
- Conta removida e depois restaurada não gera mudança.
- Mudança de regra de acesso condicional e de configuração do tenant fica para a postura M365/Google (Fase 1d).
