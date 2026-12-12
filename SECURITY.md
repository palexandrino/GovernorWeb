# Política de segurança

O GovernorWeb lida com mapas de acesso, logs de atividade e inventário de identidades. Uma falha aqui expõe exatamente o que a ferramenta deveria proteger. Relatos de vulnerabilidade são muito bem-vindos.

## Versões com suporte

O projeto está em desenvolvimento ativo, antes da 1.0. Só a versão mais recente da branch `main` recebe correções de segurança.

## Como reportar uma vulnerabilidade

**Não abra uma issue pública.** Use o reporte privado do GitHub:

1. Abra o formulário privado: https://github.com/palexandrino/GovernorWeb/security/advisories/new
   (ou, na página do repositório, aba **Security** → **Report a vulnerability**).
2. Se não puder usar o GitHub, contato pelo LinkedIn: https://www.linkedin.com/in/pfalexandrino
3. Descreva o problema, o impacto e os passos para reproduzir.

Prazos que o mantenedor se compromete a seguir:

| Etapa | Prazo |
| --- | --- |
| Confirmação de recebimento | até 3 dias úteis |
| Avaliação inicial e severidade (CVSS 4.0) | até 10 dias úteis |
| Correção de severidade crítica ou alta | até 30 dias |

Quem reportar de forma responsável recebe crédito no aviso de segurança, se quiser.

## Escopo

Estão no escopo:

- O código deste repositório (aplicação web, coletores, scripts e IaC).
- Qualquer caminho que permita ao GovernorWeb **escrever** num tenant monitorado. O produto é somente leitura por desenho, então isso é tratado como severidade alta.
- Vazamento de dados entre organizações (falha de isolamento ou de RLS).
- Exposição de credenciais, tokens ou dados pessoais em logs, respostas ou artefatos.

Fora do escopo: vulnerabilidades em dependências já corrigidas upstream e ainda não atualizadas aqui (abra um PR ou issue comum), e ataques que exigem acesso administrativo prévio ao servidor.

## Práticas do projeto

As regras de desenvolvimento seguro ficam em [CLAUDE.md](CLAUDE.md) (seção "Padrão de segurança e qualidade"). O modelo de ameaças fica em [docs/threat-model.md](docs/threat-model.md), e as permissões de API pedidas aos tenants ficam em [docs/permissions.md](docs/permissions.md).
