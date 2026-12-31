# API de métricas (ponte com o GRCWeb)

O GovernorWeb mede; o GRCWeb (ou outro consumidor) julga. Esta API entrega, para uma organização, os valores do **catálogo versionado de métricas** de identidade, postura e operação, com data, escopo e hash de cada snapshot. É só leitura, só agregados (nenhum nome, e-mail ou identificador de pessoa) e autenticada por token de API.

## Token

- Criado em **Configurações → Integração com o GRCWeb** por um ADMIN (com MFA). O valor (`gwm_<8>_<43>`) aparece uma vez; o banco guarda só o SHA-256.
- Validade de 30, 90, 180 ou 365 dias. Revogável a qualquer momento. Se quem criou deixar de ser ADMIN da organização (ou sair dela, ou a linha de membro for trocada), o banco revoga o token de vez, com registro na trilha: ele não volta a valer se a pessoa voltar.
- No máximo 10 tokens ativos por organização. Criação, revogação e cada consulta de métricas entram na trilha de auditoria (`TOKEN_API_CRIADO`, `TOKEN_API_REVOGADO`, `METRICAS_CONSULTADAS`, com o prefixo do token). A leitura do catálogo (só definições) não é auditada.
- Limite de 30 consultas por hora por token, contado depois de validar o token (resposta 429 com `Retry-After`). Uma sincronização por dia (duas consultas) é o uso esperado. Tokens bem formados e recusados pelo banco têm um disjuntor global (600 por minuto): numa enxurrada de tokens inventados, só passam tokens válidos usados nas últimas 48 horas. Pedido sem token ou malformado é recusado sem ir ao banco e não conta.

## Rotas

Todas exigem `Authorization: Bearer <token>`. Token ausente, malformado, inexistente, revogado ou vencido recebe `401 {"erro":"Token inválido."}` (com `WWW-Authenticate: Bearer error="invalid_token"`), sem dizer qual.

### `GET /api/v1/metricas`

```json
{
  "versaoCatalogo": "gw-metricas-v1",
  "organizacaoId": "…",
  "geradoEm": "2027-01-02T12:00:00.000Z",
  "conectores": [{ "id": "…", "tipo": "MICROSOFT", "nome": "Tenant principal", "ultimaColetaEm": "…" }],
  "metricas": [
    {
      "codigo": "identity.admins_without_mfa",
      "valor": 0,
      "unidade": "contagem",
      "coletadoEm": "2027-01-02T06:00:00.000Z",
      "indeterminado": false,
      "escopo": { "organizacaoId": "…", "conectores": ["…"] },
      "detalhe": { "regra": "ADMIN_SEM_MFA" },
      "hash": "sha256 em hexadecimal"
    }
  ]
}
```

- `coletadoEm`: data do dado mais antigo usado (o conector ativo coletado há mais tempo). Nulo quando nenhum conector foi coletado. Nas métricas `platform.*`, o momento da consulta.
- `indeterminado`: `true` quando falta dado para afirmar o valor: nenhuma coleta, conta privilegiada com MFA desconhecido (sem Entra ID P1; contas do Azure DevOps ficam fora, porque a autenticação delas é do Entra), nenhuma conta com situação de MFA conhecida ou nenhum conector. O valor vem, mas não deve ser tratado como conforme. O GRCWeb trata indeterminado como desvio.
- `hash`: SHA-256 do JSON canônico (chaves ordenadas em todos os níveis, como na RFC 8785) de `versaoCatalogo` + todos os campos da métrica menos o próprio `hash`. Serve para o consumidor guardar o snapshot como evidência e conferir depois a integridade do que guardou. Não é assinatura: não prova sozinho que o snapshot veio do GovernorWeb, e `geradoEm` fica fora dele.
- Percentuais são arredondados para baixo (94,996% sai 94,99%), para não passar num limiar por arredondamento.

### `GET /api/v1/metricas/catalogo`

Definição de cada métrica: código, título, descrição, unidade, direção (`menor_melhor` ou `maior_melhor`), limiar sugerido e referências (ISO/IEC 27001:2022, PCI DSS v4.0.1, CIS Controls v8.1, LGPD).

## Catálogo `gw-metricas-v1`

| Código | Unidade | Limiar sugerido | Referências |
| --- | --- | --- | --- |
| `identity.admins_without_mfa` | contagem | = 0 | ISO A.8.5 · PCI 8.4.1 · CIS 6.5 · LGPD art. 46 |
| `identity.admins_without_phishing_resistant_mfa` | contagem | = 0 | ISO A.8.5 · CIS 6.5 |
| `identity.mfa_coverage` | percentual | ≥ 95 | ISO A.8.5 · PCI 8.4.2 · CIS 6.3 · LGPD art. 46 |
| `identity.privileged_accounts` | contagem | (informativa) | ISO A.8.2 · PCI 7.2.2 |
| `identity.permanent_privilege` | contagem | = 0 | ISO A.8.2 · PCI 7.2.2 |
| `identity.orphan_accounts` | contagem | = 0 | ISO A.5.18 · PCI 8.2.5 · CIS 6.2 · LGPD art. 46 |
| `identity.inactive_accounts_90d` | contagem | = 0 | ISO A.5.18 · PCI 8.2.6 · CIS 5.3 |
| `identity.inactive_guests_90d` | contagem | = 0 | ISO A.5.19, A.5.18 · CIS 5.3 |
| `apps.credentials_expired` | contagem | = 0 | ISO A.5.17 |
| `devices.noncompliant` | contagem | = 0 | ISO A.8.1 · CIS 4.1 |
| `devices.unencrypted` | contagem | = 0 | ISO A.8.1 · CIS 3.6 · LGPD art. 46 |
| `posture.critical_findings` | contagem | = 0 | ISO A.8.9 |
| `threats.detections_untriaged_24h` | contagem | = 0 | ISO A.5.25 · PCI 10.4.3 · CIS 8.11 |
| `threats.high_severity_detections_30d` | contagem | — | ISO A.8.16 · CIS 13.1 |
| `identity.high_risk_people` | contagem | — | ISO A.8.2 · A.8.16 |
| `identity.privileged_role_grants_30d` | contagem | — | ISO A.8.2 · CIS 5.4 · PCI 7.2.2 |
| `access.days_since_last_review` | contagem (dias) | <= 180 | ISO A.5.18 · PCI 7.2.4 · CIS 5.1 |
| `access.revocations_not_applied` | contagem | = 0 | ISO A.5.18 · PCI 7.2.4 · CIS 6.2 |
| `platform.collection_coverage` | percentual | ≥ 100 | ISO A.8.16 · PCI 10.7.2 |
| `platform.audit_chain_integrity` | booleano (1/0) | = 1 | ISO A.8.15 · PCI 10.3.4 |

As métricas `threats.*` e `identity.high_risk_people` usam só contagens das detecções (ver [deteccoes.md](deteccoes.md)): nenhuma evidência nem pessoa sai pela API. As métricas com regra de postura contam as constatações abertas da mesma regra da tela de postura: o número é o mesmo nos dois lugares. O limiar é só ponto de partida; quem decide é o consumidor.

Limites conhecidos: papéis privilegiados atribuídos por grupo do Entra ainda não entram nas métricas de privilégio; `identity.permanent_privilege` só mede tenants Microsoft que já usam PIM e não conta o Global Administrator; `identity.inactive_accounts_90d` depende do último login informado pela fonte (sem Entra ID P1, as contas do Entra ficam de fora).

**Versão.** Acrescentar métrica não muda a versão. Mudar o significado de uma métrica exige código novo e versão nova do catálogo.

## Exemplo

```bash
curl -s -H "Authorization: Bearer $GW_TOKEN" https://governorweb.exemplo.com.br/api/v1/metricas | jq '.metricas[] | {codigo, valor}'
```
