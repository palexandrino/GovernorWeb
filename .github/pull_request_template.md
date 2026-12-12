## O que muda

<!-- Descreva a mudança em poucas linhas. -->

## Checklist de segurança

- [ ] Toda rota ou Server Action nova checa sessão, papel e organização, e valida entrada com Zod
- [ ] Nenhuma chamada nova a tenant monitorado escreve, cria, altera ou apaga algo
- [ ] Nenhum segredo, token ou dado pessoal no diff, em logs ou em mensagens de erro
- [ ] Testes negativos incluídos (outra organização, papel sem permissão, entrada inválida)
- [ ] `docs/permissions.md` atualizado, se entrou permissão de API nova
- [ ] `docs/threat-model.md` atualizado, se a mudança cria ou altera uma fronteira de confiança
- [ ] CHANGELOG atualizado
