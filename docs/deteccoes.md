# Detecções e score de risco (M12)

Desde a v0.3.0-alpha.1, o GovernorWeb procura sinais de ataque à identidade nos logs que já coleta (logins e auditoria do Entra ID, login e console do Google Workspace) e junta tudo num score de risco por pessoa. O produto aponta e registra. Revogar sessão, trocar senha ou desabilitar conta é decisão do processo de resposta de quem usa (regra 7 do projeto: nenhuma remediação automática).

## Como funciona

```mermaid
flowchart LR
    F["Fonte<br/>(Entra, Google)"] -->|"GET dos logs"| C["Coletor"]
    C -->|"eventos normalizados (OCSF)"| T[("timeline")]
    C -->|"mesmos eventos, em memória"| R["Regras de detecção<br/>src/lib/deteccao/regras.ts"]
    U[("último login por conta<br/>horário e país")] <-->|"só o coletor"| R
    R -->|"detecções (sempre ABERTA)"| D[("deteccao")]
    D -->|"evidência: ADMIN ou leitor com timeline"| W["Painel: Detecções e Pessoa 360"]
    D -->|"só contagem"| S["Score de risco e métricas"]
```

- **Sem ler a timeline.** Desde a alpha.9 o coletor não tem leitura da tabela de eventos. As regras rodam sobre os eventos que a própria coleta acabou de ler da fonte, ainda em memória.
- **Entre uma coleta e outra.** A janela de cada coleta começa 1 hora antes do fim da anterior, então rajadas curtas (até 30 minutos) aparecem inteiras na coleta seguinte. Para a viagem impossível, que compara com o login anterior, o coletor guarda só o último login com sucesso de cada conta (horário e país) em `deteccao_ultimo_login`. Essa tabela é só dele, e a retenção da timeline também se aplica a ela.
- **Sem duplicar.** Cada detecção tem uma chave estável: o conector mais o id do evento que disparou. Se duas coletas sobrepostas virem o mesmo ataque, a segunda não grava nada. Nas regras de contagem e sequência, o coletor também suprime uma nova detecção quando já existe uma da mesma regra para a mesma conta dentro da janela, porque a rajada pode ter sido vista a partir de outro evento.
- **Declarativas.** Cada regra é um objeto: seleção por campos (fonte, classe OCSF, atividade, resultado, valores de detalhe, termos de uma lista), tipo de correlação, limiar, janela, severidade, técnica do MITRE ATT&CK e recomendação. Mudar um limiar ou acrescentar uma atividade não mexe no avaliador.

## Regras

| Regra | Tipo | Dispara quando | Severidade | MITRE ATT&CK |
| --- | --- | --- | --- | --- |
| `VIAGEM_IMPOSSIVEL` | Correlação de país | Dois logins com sucesso da mesma conta no Entra, em países diferentes, com menos de 2 horas entre eles (também contra o último login da coleta anterior) | Alta | [T1078](https://attack.mitre.org/techniques/T1078/) Valid Accounts |
| `FORCA_BRUTA_SUCESSO` | Sequência | 10 ou mais senhas erradas em 30 minutos (Entra: códigos 50126 e 50053; Google: `login_failure`) seguidas de login com sucesso da mesma conta. Interrupções normais do login, como MFA exigido, não contam | Alta | [T1110](https://attack.mitre.org/techniques/T1110/) Brute Force |
| `RAJADA_MFA` | Contagem | 5 ou mais falhas na etapa de MFA (Entra, código 500121) da mesma conta em 15 minutos: fadiga de MFA. Uma detecção por rajada | Alta | [T1621](https://attack.mitre.org/techniques/T1621/) MFA Request Generation |
| `NOVO_ADMIN` | Evento | Role privilegiada atribuída no Entra (ativa ou elegível, direto ou pelo PIM) ou role atribuída no console do Google. A ativação de role elegível não conta: o PIM a replica no diretório como "Add member to role" iniciado pelo app MS-PIM, que fica de fora (a atribuição pelo PIM é apontada pelo evento do próprio PIM, sem duplicar). A detecção é de quem recebeu a role | Alta; crítica para Global Administrator | [T1098.003](https://attack.mitre.org/techniques/T1098/003/) Additional Cloud Roles |
| `CONSENTIMENTO_PERMISSAO_ALTA` | Evento | Consentimento de aplicativo, concessão delegada via API ("Add delegated permission grant") ou permissão de aplicação ("Add app role assignment to service principal") com permissão ampla: e-mail (`Mail.Read`, `Mail.ReadWrite`, `Mail.Send`…), arquivos e sites (`Files.*.All`, `Sites.*.All`), diretório e roles (`Directory.ReadWrite.All`, `RoleManagement.ReadWrite.Directory`, `AppRoleAssignment.ReadWrite.All`…) ou Exchange (`full_access_as_app`, `EWS.AccessAsUser.All`). Compara termos inteiros (`Mail.ReadBasic` não conta como `Mail.Read`), no texto inteiro e só no lado novo da mudança ("antes => depois"): o coletor calcula `permissoesAltas` antes de cortar o texto para caber na coluna | Alta | [T1528](https://attack.mitre.org/techniques/T1528/) Steal Application Access Token |

Que roles contam como privilegiadas, no Entra, vem da mesma lista usada na postura (`ROLES_PRIVILEGIADAS`, base CISA SCuBA MS.AAD.7). O papel atribuído e as permissões do consentimento são lidos dos `modifiedProperties` da auditoria do diretório, que já vem com a permissão `AuditLog.Read.All`. Nenhuma permissão nova de API foi necessária.

### Falsos positivos conhecidos

- **Viagem impossível:** VPN, proxy corporativo ou saída de internet em outro país podem causar. Use "Falso positivo" com o motivo. O país vem da geolocalização do IP feita pelo Entra.
- **Força bruta:** um script ou serviço com senha antiga pode errar várias vezes e depois acertar, quando alguém corrige a senha.
- **Novo admin:** atribuição planejada. O próprio fato de a detecção existir é a evidência de que a mudança aconteceu. Reconheça quando houver pedido aprovado.

### Limites conhecidos

- O app iniciador e o formato das permissões nos eventos do Graph foram implementados pela documentação e por exemplos públicos. A confirmação com logs reais fica para os testes no tenant de laboratório.
- Se uma janela de coleta passar de cerca de 200 mil logins no Entra (limite de páginas do cliente Graph), a coleta falha em vez de processar parcialmente. Um password spray muito grande e longo pode, assim, atrasar as detecções até a coleta ser ajustada. A paginação por fatias de tempo está no backlog.
- Regra fixa, sem linha de base por pessoa: quem conhece os limiares pode ficar abaixo deles.

## Triagem

Só um ADMIN faz a triagem: **Reconhecer**, **Falso positivo** (com motivo opcional, até 500 caracteres) e **Reabrir**. O banco garante as regras:

- a web só pode alterar `estado`, `triada_por` e `nota_triagem` (grant por coluna);
- `triada_por` precisa ser o operador da sessão, e `triada_em` é carimbada pelo banco (trigger);
- a ação vai para a trilha de auditoria (`DETECCAO_TRIADA`) com regra, estado anterior, estado novo e se houve nota, mas sem o texto da nota, que pode citar a pessoa.

Falso positivo sai do score e das métricas. Reconhecida continua contando: o ataque aconteceu.

## Quem vê o quê (LGPD)

| Informação | Quem vê |
| --- | --- |
| Lista e evidência das detecções (país, IP, horários, permissões) | ADMIN ou leitor com acesso à timeline, pela mesma RLS da timeline. Cada consulta à lista vai para a trilha (`DETECCOES_CONSULTADAS`); na Pessoa 360, a quantidade entra no registro `TIMELINE_CONSULTADA` |
| Score de risco e contagens por severidade | Qualquer membro da organização, por função do banco que não devolve evidência |
| Métricas para o GRCWeb | Só agregados (sem pessoa), pela API com token |

A evidência segue a retenção da timeline: detecções e último login mais antigos que o prazo configurado são apagados junto com os eventos.

## Score de risco

De 0 a 100, calculado na leitura (sem tabela própria) em `src/lib/risco/score.ts`:

| Fator | Pontos | Como conta |
| --- | --- | --- |
| Privilégio | até 30 | Role privilegiada ativa (30) ou só elegível no PIM (15) |
| Exposição | até 30 | Constatações de postura abertas: crítica 15, alta 8, média 3, baixa 1 |
| Detecções | até 40 | Detecções dos últimos 30 dias, menos falso positivo: crítica 30, alta 20, média 8, baixa 3 |
| Agravante | +10 | Conta privilegiada (ativa ou elegível) com detecção recente |

As faixas são: baixo (menos de 25), médio (25 a 49), alto (50 a 74) e crítico (75 ou mais). A lógica segue a dos produtos de ITDR: privilégio é o impacto, postura é a probabilidade e detecção é o sinal de que algo já está acontecendo. Cada fator aparece na Pessoa 360 com o que somou.

## Métricas para o GRCWeb

| Código | O que mede | Limiar sugerido |
| --- | --- | --- |
| `threats.detections_untriaged_24h` | Detecções abertas, detectadas há mais de 24 horas | `= 0` (ISO 27001 A.5.25, PCI DSS 10.4.3, CIS 8.11) |
| `threats.high_severity_detections_30d` | Detecções altas ou críticas em 30 dias, menos falso positivo | sem limiar (tendência) |
| `identity.high_risk_people` | Pessoas com score de 50 ou mais | sem limiar |

## Como acrescentar uma regra

1. Acrescente o objeto em `REGRAS_DETECCAO` (`src/lib/deteccao/regras.ts`) com id em maiúsculas, tipo (`EVENTO`, `CONTAGEM`, `SEQUENCIA` ou `VIAGEM`), seleção, severidade, técnica do MITRE e recomendação.
2. Se a regra precisar de um campo que o coletor ainda não traz, acrescente-o aos `detalhes` do evento no conector, sempre só metadado.
3. Escreva os testes em `src/lib/deteccao/regras.test.ts`: o caso que dispara, os casos parecidos que não devem disparar e o caso das coletas sobrepostas.
4. Atualize a tabela acima e o CHANGELOG.
