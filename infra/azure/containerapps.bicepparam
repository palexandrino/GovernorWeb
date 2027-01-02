// Parâmetros de exemplo. Os segredos vêm de variáveis de ambiente do terminal,
// nunca de arquivo versionado. Veja docs/implantacao-azure.md.
using 'containerapps.bicep'

param prefixo = readEnvironmentVariable('GW_PREFIXO', 'gwlab')
param imagem = readEnvironmentVariable('GW_IMAGEM')
param implantarAplicacao = readEnvironmentVariable('GW_IMPLANTAR_APLICACAO', 'true') == 'true'
param acrNome = readEnvironmentVariable('GW_ACR', '')
param ipsPermitidos = map(split(readEnvironmentVariable('GW_IPS_PERMITIDOS'), ','), ip => trim(ip))

param postgresAdminSenha = readEnvironmentVariable('GW_PG_ADMIN_SENHA')
param senhaApp = readEnvironmentVariable('GW_PG_APP_SENHA')
// Role própria do coletor no banco (issue #52). Obrigatória com GW_IMAGEM_COLETOR.
param senhaColetor = readEnvironmentVariable('GW_PG_COLETOR_SENHA', '')
param nextauthSecret = readEnvironmentVariable('GW_NEXTAUTH_SECRET')
param totpChave = readEnvironmentVariable('GW_TOTP_CHAVE')
param entraClientId = readEnvironmentVariable('GW_ENTRA_CLIENT_ID')
param entraTenantId = readEnvironmentVariable('GW_ENTRA_TENANT_ID')
param entraClientSecret = readEnvironmentVariable('GW_ENTRA_CLIENT_SECRET')

// Coletor (opcional). Sem GW_IMAGEM_COLETOR, nada do coletor é implantado.
// As credenciais dos tenants vão só para a identidade do coletor (ver docs/implantacao-azure.md).
param imagemColetor = readEnvironmentVariable('GW_IMAGEM_COLETOR', '')
// Âncora da trilha de auditoria no Blob: ligue (true) só depois de bloquear a política de imutabilidade.
param ancoraBlobAtiva = readEnvironmentVariable('GW_ANCORA_BLOB_ATIVA', 'false') == 'true'
param emailAlertasAuditoria = readEnvironmentVariable('GW_EMAIL_ALERTAS', '')
param politicaAncoraBloqueada = readEnvironmentVariable('GW_ANCORA_POLITICA_BLOQUEADA', 'false') == 'true'
param msClientId = readEnvironmentVariable('GW_MS_CLIENT_ID', '')
param msCertPem = readEnvironmentVariable('GW_MS_CERT_PEM', '')
param msKeyPem = readEnvironmentVariable('GW_MS_KEY_PEM', '')
param googleSaEmail = readEnvironmentVariable('GW_GOOGLE_SA_EMAIL', '')
param googleSaKeyPem = readEnvironmentVariable('GW_GOOGLE_SA_KEY_PEM', '')
// Federação sem chave (recomendado; ver docs/onboarding.md). Com ela, GW_GOOGLE_SA_KEY_PEM é ignorada.
param googleWifAudience = readEnvironmentVariable('GW_GOOGLE_WIF_AUDIENCE', '')
param googleWifRecursoEntra = readEnvironmentVariable('GW_GOOGLE_WIF_RECURSO_ENTRA', '')
// Alertas por webhook (opcional; ver docs/alertas.md). A URL e a chave vão para o Key Vault.
param alertaWebhookUrl = readEnvironmentVariable('GW_ALERTA_WEBHOOK_URL', '')
param alertaWebhookSegredo = readEnvironmentVariable('GW_ALERTA_WEBHOOK_SEGREDO', '')
param alertaSeveridadeMinima = readEnvironmentVariable('GW_ALERTA_SEVERIDADE_MINIMA', 'ALTA')

// Outras integrações de saída (opcionais; ver docs/alertas.md). Senhas e tokens vão para o Key Vault.
param alertaEmailSmtpHost = readEnvironmentVariable('GW_ALERTA_EMAIL_SMTP_HOST', '')
param alertaEmailSmtpPorta = readEnvironmentVariable('GW_ALERTA_EMAIL_SMTP_PORTA', '587')
param alertaEmailSmtpUsuario = readEnvironmentVariable('GW_ALERTA_EMAIL_SMTP_USUARIO', '')
param alertaEmailSmtpSenha = readEnvironmentVariable('GW_ALERTA_EMAIL_SMTP_SENHA', '')
param alertaEmailDe = readEnvironmentVariable('GW_ALERTA_EMAIL_DE', '')
param alertaEmailPara = readEnvironmentVariable('GW_ALERTA_EMAIL_PARA', '')
param alertaSentinel = readEnvironmentVariable('GW_ALERTA_SENTINEL', '') == '1'
param alertaSentinelWorkspaceNome = readEnvironmentVariable('GW_ALERTA_SENTINEL_WORKSPACE', '')
param alertaSentinelWorkspaceRg = readEnvironmentVariable('GW_ALERTA_SENTINEL_WORKSPACE_RG', '')
param alertaSyslogHost = readEnvironmentVariable('GW_ALERTA_SYSLOG_HOST', '')
param alertaSyslogPorta = readEnvironmentVariable('GW_ALERTA_SYSLOG_PORTA', '6514')
param alertaSyslogCaPem = readEnvironmentVariable('GW_ALERTA_SYSLOG_CA_PEM', '')
param alertaSyslogNomeServidor = readEnvironmentVariable('GW_ALERTA_SYSLOG_NOME_SERVIDOR', '')
param alertaJiraUrl = readEnvironmentVariable('GW_ALERTA_JIRA_URL', '')
param alertaJiraEmail = readEnvironmentVariable('GW_ALERTA_JIRA_EMAIL', '')
param alertaJiraToken = readEnvironmentVariable('GW_ALERTA_JIRA_TOKEN', '')
param alertaJiraProjeto = readEnvironmentVariable('GW_ALERTA_JIRA_PROJETO', '')
param alertaServiceNowUrl = readEnvironmentVariable('GW_ALERTA_SERVICENOW_URL', '')
param alertaServiceNowUsuario = readEnvironmentVariable('GW_ALERTA_SERVICENOW_USUARIO', '')
param alertaServiceNowSenha = readEnvironmentVariable('GW_ALERTA_SERVICENOW_SENHA', '')
param alertaServiceNowGrupo = readEnvironmentVariable('GW_ALERTA_SERVICENOW_GRUPO', '')
