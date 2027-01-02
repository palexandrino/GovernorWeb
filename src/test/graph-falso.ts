/**
 * APIs falsas (Graph, Google e endpoints de token) para os testes. Dados fictícios.
 * Cada rota devolve um corpo fixo; rota desconhecida devolve 404 e é registrada.
 */
export type Rotas = Record<string, { status?: number; corpo?: unknown } | ((url: URL) => { status?: number; corpo?: unknown })>;

export function criarFetchFalso(rotas: Rotas) {
  const chamadas: { metodo: string; url: string; corpo?: string }[] = [];
  const fetchFalso: typeof fetch = async (entrada, init) => {
    const url = new URL(String(entrada));
    const metodo = (init?.method ?? "GET").toUpperCase();
    chamadas.push({ metodo, url: url.toString(), corpo: typeof init?.body === "string" ? init.body : undefined });
    const chave = `${metodo} ${url.host}${url.pathname}`;
    // eslint-disable-next-line security/detect-object-injection -- chave de teste
    const rota = rotas[chave];
    if (!rota) return new Response(JSON.stringify({ error: "rota não simulada", chave }), { status: 404 });
    const r = typeof rota === "function" ? rota(url) : rota;
    return new Response(JSON.stringify(r.corpo ?? {}), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return { fetchFalso, chamadas };
}

export const AGORA = new Date("2026-12-30T12:00:00Z");
const dias = (n: number) => new Date(AGORA.getTime() - n * 86_400_000).toISOString();

export const TENANT = "11111111-2222-3333-4444-555555555555";
export const GA = "62e90394-69f5-4237-9190-012177145e10";

/** Tenant Microsoft fictício: Ana (admin com FIDO2), Bruno (admin sem MFA), Carla (inativa), convidado antigo. */
/** Data relativa ao AGORA fixo dos testes (as regras de vencimento recebem o mesmo AGORA). */
export const emDias = (d: number) => new Date(AGORA.getTime() + d * 86_400_000).toISOString();

export const rotasMicrosoft: Rotas = {
  // M7: configuração do tenant fictício — padrões de segurança desligados, acesso condicional com MFA
  // para todos (sem força resistente a phishing) e bloqueio de legado, SMS habilitado, usuários
  // registram apps e consentem, sem fluxo de consentimento, senha do domínio expirando em 90 dias.
  "GET graph.microsoft.com/v1.0/policies/identitySecurityDefaultsEnforcementPolicy": { corpo: { isEnabled: false } },
  "GET graph.microsoft.com/v1.0/identity/conditionalAccess/policies": {
    corpo: {
      value: [
        { id: "ca-mfa", displayName: "MFA para todos", state: "enabled", conditions: { users: { includeUsers: ["All"], excludeUsers: ["conta-emergencia"] }, applications: { includeApplications: ["All"] }, clientAppTypes: ["all"] }, grantControls: { builtInControls: ["mfa"] } },
        { id: "ca-legado", displayName: "Bloquear autenticação legada", state: "enabled", conditions: { users: { includeUsers: ["All"] }, applications: { includeApplications: ["All"] }, clientAppTypes: ["exchangeActiveSync", "other"] }, grantControls: { builtInControls: ["block"] } },
        { id: "ca-relatorio", displayName: "Admins com chave (só relatório)", state: "enabledForReportingButNotEnforced", conditions: { users: { includeRoles: ["62e90394-69f5-4237-9190-012177145e10"] }, applications: { includeApplications: ["All"] } }, grantControls: { authenticationStrength: { id: "00000000-0000-0000-0000-000000000004" } } },
      ],
    },
  },
  "GET graph.microsoft.com/v1.0/policies/authorizationPolicy": {
    corpo: { allowInvitesFrom: "everyone", guestUserRoleId: "10dae51f-b6af-4016-8d66-8c2a99b929b3", defaultUserRolePermissions: { allowedToCreateApps: true, permissionGrantPoliciesAssigned: ["ManagePermissionGrantsForSelf.microsoft-user-default-low"] } },
  },
  "GET graph.microsoft.com/v1.0/policies/adminConsentRequestPolicy": { corpo: { isEnabled: false } },
  "GET graph.microsoft.com/v1.0/policies/authenticationMethodsPolicy": {
    corpo: { policyMigrationState: "migrationInProgress", authenticationMethodConfigurations: [{ id: "Fido2", state: "enabled" }, { id: "Sms", state: "enabled" }, { id: "Voice", state: "disabled" }, { id: "Email", state: "disabled" }] },
  },
  "GET graph.microsoft.com/v1.0/domains": {
    corpo: { value: [{ id: "contoso-ficticio.onmicrosoft.com", isVerified: true, authenticationType: "Managed", passwordValidityPeriodInDays: 90 }, { id: "nao-verificado.exemplo", isVerified: false, authenticationType: "Managed", passwordValidityPeriodInDays: 90 }] },
  },
  // Fase 1b: aplicativos (só metadados das credenciais) e devices — tudo fictício
  "GET graph.microsoft.com/v1.0/applications": {
    corpo: {
      value: [
        {
          id: "app-erp",
          appId: "11111111-0000-0000-0000-000000000001",
          displayName: "Integração ERP",
          passwordCredentials: [{ keyId: "s-erp", displayName: "produção", startDateTime: emDias(-170), endDateTime: emDias(10) }],
          keyCredentials: [],
          owners: [{ id: "u-ana", userPrincipalName: "Ana.Souza@empresa-demo.com.br" }],
        },
        {
          id: "app-legado",
          appId: "11111111-0000-0000-0000-000000000002",
          displayName: "Portal legado",
          passwordCredentials: [{ keyId: "s-legado", startDateTime: emDias(-400), endDateTime: emDias(-5) }],
          keyCredentials: [],
          owners: [],
        },
        {
          id: "app-rh",
          appId: "11111111-0000-0000-0000-000000000003",
          displayName: "Sync RH",
          passwordCredentials: [{ keyId: "s-rh", startDateTime: emDias(-30), endDateTime: emDias(700) }],
          keyCredentials: [{ keyId: "c-rh", displayName: "CN=sync-rh", startDateTime: emDias(-30), endDateTime: emDias(335), key: "NAO-DEVE-SER-LIDO" }],
          owners: [],
        },
      ],
    },
  },
  "GET graph.microsoft.com/v1.0/servicePrincipals": {
    corpo: {
      value: [
        { id: "sp-graph", appId: "00000003-0000-0000-c000-000000000000", displayName: "Microsoft Graph", servicePrincipalType: "Application", passwordCredentials: [], keyCredentials: [] },
        { id: "sp-mi", displayName: "func-coletor", servicePrincipalType: "ManagedIdentity", keyCredentials: [{ keyId: "mi-1", endDateTime: emDias(90) }] },
        {
          id: "sp-saml",
          appId: "11111111-0000-0000-0000-000000000009",
          displayName: "SSO do fornecedor",
          servicePrincipalType: "Application",
          accountEnabled: true,
          appOwnerOrganizationId: "99999999-9999-9999-9999-999999999999",
          keyCredentials: [{ keyId: "c-saml", displayName: "SAML", startDateTime: emDias(-300), endDateTime: emDias(65) }],
        },
      ],
    },
  },
  "GET graph.microsoft.com/v1.0/devices": {
    corpo: {
      value: [
        { id: "d-ana", deviceId: "dev-ana", displayName: "NB-ANA", operatingSystem: "Windows", operatingSystemVersion: "10.0.26100", trustType: "AzureAd", isCompliant: true, isManaged: true, accountEnabled: true, approximateLastSignInDateTime: emDias(-1), registeredOwners: [{ id: "u-ana" }] },
        { id: "d-bruno", deviceId: "dev-bruno", displayName: "iPhone do Bruno", operatingSystem: "iOS", trustType: "Workplace", isCompliant: false, isManaged: false, accountEnabled: true, approximateLastSignInDateTime: emDias(-3), registeredOwners: [{ id: "u-bruno" }] },
      ],
    },
  },
  "GET graph.microsoft.com/v1.0/deviceManagement/managedDevices": {
    corpo: {
      value: [
        { id: "m-ana", deviceName: "NB-ANA", operatingSystem: "Windows", complianceState: "compliant", isEncrypted: false, lastSyncDateTime: emDias(0), userId: "u-ana", azureADDeviceId: "DEV-ANA" },
        { id: "m-antigo", deviceName: "NB-ANTIGO", operatingSystem: "Windows", complianceState: "compliant", isEncrypted: true, lastSyncDateTime: emDias(-60), userId: "u-bruno" },
      ],
    },
  },
  [`POST login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`]: { corpo: { access_token: "token-ficticio", expires_in: 3600 } },
  "GET graph.microsoft.com/v1.0/users": {
    corpo: {
      value: [
        { id: "u-ana", displayName: "Ana Souza", userPrincipalName: "ana.souza@empresa-demo.com.br", mail: "ana.souza@empresa-demo.com.br", accountEnabled: true, userType: "Member", employeeId: "1001", createdDateTime: dias(400), signInActivity: { lastSignInDateTime: dias(1) }, assignedLicenses: [{ skuId: "sku-e5" }] },
        { id: "u-bruno", displayName: "Bruno Lima", userPrincipalName: "bruno.lima@empresa-demo.com.br", mail: "bruno.lima@empresa-demo.com.br", accountEnabled: true, userType: "Member", createdDateTime: dias(300), signInActivity: { lastSignInDateTime: dias(2) }, assignedLicenses: [] },
        { id: "u-carla", displayName: "Carla Mendes", userPrincipalName: "carla.mendes@empresa-demo.com.br", mail: "carla.mendes@empresa-demo.com.br", accountEnabled: true, userType: "Member", createdDateTime: dias(500), signInActivity: { lastSignInDateTime: dias(120) }, assignedLicenses: [{ skuId: "sku-e5" }] },
        { id: "u-guest", displayName: "Parceiro Externo", userPrincipalName: "parceiro_externo.test#EXT#@empresademo.onmicrosoft.com", mail: "parceiro@externo.test", accountEnabled: true, userType: "Guest", createdDateTime: dias(300), signInActivity: { lastSignInDateTime: dias(200) } },
        { id: "u-diego", displayName: "Diego Rocha", userPrincipalName: "diego.rocha@empresa-demo.com.br", mail: "diego.rocha@empresa-demo.com.br", accountEnabled: false, userType: "Member", createdDateTime: dias(600), assignedLicenses: [{ skuId: "sku-e5" }] },
      ],
    },
  },
  "GET graph.microsoft.com/v1.0/reports/authenticationMethods/userRegistrationDetails": {
    corpo: {
      value: [
        { id: "u-ana", isMfaRegistered: true, methodsRegistered: ["fido2SecurityKey", "microsoftAuthenticatorPush"] },
        { id: "u-bruno", isMfaRegistered: false, methodsRegistered: [] },
        { id: "u-carla", isMfaRegistered: true, methodsRegistered: ["microsoftAuthenticatorPush"] },
      ],
    },
  },
  "GET graph.microsoft.com/v1.0/subscribedSkus": { corpo: { value: [{ skuId: "sku-e5", skuPartNumber: "SPE_E5" }] } },
  "GET graph.microsoft.com/v1.0/groups": { corpo: { value: [{ id: "g-ti", displayName: "TI", securityEnabled: true, groupTypes: [] }] } },
  "GET graph.microsoft.com/v1.0/groups/g-ti/members/microsoft.graph.user": { corpo: { value: [{ id: "u-ana" }, { id: "u-bruno" }, { id: "fora-do-snapshot" }] } },
  "GET graph.microsoft.com/v1.0/roleManagement/directory/roleDefinitions": {
    corpo: { value: [{ id: "def-ga", displayName: "Global Administrator", templateId: GA }, { id: "def-leitor", displayName: "Directory Readers", templateId: "88d8e3e3-8f55-4a1e-953a-9b9898b8876b" }] },
  },
  "GET graph.microsoft.com/v1.0/roleManagement/directory/roleAssignments": {
    corpo: { value: [{ principalId: "u-ana", roleDefinitionId: "def-ga", directoryScopeId: "/" }, { principalId: "u-bruno", roleDefinitionId: "def-ga", directoryScopeId: "/" }, { principalId: "u-carla", roleDefinitionId: "def-leitor", directoryScopeId: "/" }] },
  },
  // Sem licença P2: o PIM responde 403 e a coleta segue com aviso.
  "GET graph.microsoft.com/v1.0/roleManagement/directory/roleEligibilitySchedules": { status: 403, corpo: { error: { code: "Forbidden" } } },
  // Sem P2, o PIM costuma responder 400 (licença exigida): o conector segue sem a informação.
  "GET graph.microsoft.com/v1.0/roleManagement/directory/roleAssignmentScheduleInstances": { status: 400, corpo: { error: { code: "AadPremiumLicenseRequired" } } },
  "GET graph.microsoft.com/v1.0/auditLogs/signIns": {
    corpo: {
      value: [
        { id: "s1", createdDateTime: dias(1), userId: "u-ana", userPrincipalName: "ana.souza@empresa-demo.com.br", appDisplayName: "Office 365", ipAddress: "203.0.113.10", location: { city: "Rio de Janeiro", countryOrRegion: "BR" }, status: { errorCode: 0 } },
        { id: "s2", createdDateTime: dias(1), userId: "u-bruno", userPrincipalName: "bruno.lima@empresa-demo.com.br", appDisplayName: "Azure Portal", ipAddress: "198.51.100.7", location: { countryOrRegion: "PT" }, status: { errorCode: 50126, failureReason: "Senha inválida" } },
      ],
    },
  },
  "GET graph.microsoft.com/v1.0/auditLogs/directoryAudits": {
    corpo: { value: [{ id: "a1", activityDateTime: dias(3), activityDisplayName: "Add member to role", category: "RoleManagement", result: "success", initiatedBy: { user: { id: "u-ana", userPrincipalName: "ana.souza@empresa-demo.com.br" } }, targetResources: [{ userPrincipalName: "bruno.lima@empresa-demo.com.br", type: "User" }] }] },
  },
};

/** Domínio Google fictício: Ana (ativa), Diego (ativo aqui, desabilitado no Entra = órfã), Elisa (super admin sem 2SV). */
// ─── Azure DevOps (organização fictícia "empresa-demo") ───────────────────────
const VSAEX = "vsaex.dev.azure.com/empresa-demo/_apis";
const VSSPS = "vssps.dev.azure.com/empresa-demo/_apis";
const usuarioDevOps = (descriptor: string, nome: string, email: string, extra: Record<string, unknown> = {}) => ({
  descriptor, displayName: nome, principalName: email, mailAddress: email, origin: "aad", originId: `oid-${descriptor}`, metaType: "member", subjectKind: "user", ...extra,
});
export const rotasDevOps: Rotas = {
  // Duas páginas (continuationToken no corpo), como a API 7.1 devolve.
  [`GET ${VSAEX}/userentitlements`]: (url) =>
    url.searchParams.get("continuationToken") === "pagina-2"
      ? {
          corpo: {
            items: [
              // Diego: desabilitado no Entra (rotasMicrosoft) e ainda ativo e admin da coleção no DevOps
              { id: "e4", user: usuarioDevOps("aad.diego", "Diego Rocha", "diego.rocha@empresa-demo.com.br", { originId: "u-diego" }), accessLevel: { licenseDisplayName: "Basic", status: "active" }, lastAccessedDate: emDias(-5), dateCreated: emDias(-700) },
              // Conta Microsoft pessoal (msa) cadastrada com o e-mail corporativo da Carla: não é a Carla.
              { id: "e5", user: usuarioDevOps("msa.carla", "Carla (pessoal)", "carla.mendes@empresa-demo.com.br", { origin: "msa", originId: "00034001-aaaa" }), accessLevel: { licenseDisplayName: "Stakeholder", status: "active" }, lastAccessedDate: emDias(-1), dateCreated: emDias(-30) },
            ],
            continuationToken: null,
          },
        }
      : {
          corpo: {
            items: [
              { id: "e1", user: usuarioDevOps("aad.ana", "Ana Souza", "Ana.Souza@empresa-demo.com.br", { originId: "u-ana" }), accessLevel: { licenseDisplayName: "Basic", status: "active" }, lastAccessedDate: emDias(-2), dateCreated: emDias(-400) },
              { id: "e2", user: usuarioDevOps("aad.bruno", "Bruno Lima", "bruno.lima@empresa-demo.com.br", { originId: "U-BRUNO" }), accessLevel: { licenseDisplayName: "Basic + Test Plans", status: "active" }, lastAccessedDate: emDias(-120), dateCreated: emDias(-900) },
              { id: "e3", user: usuarioDevOps("aad.ext", "Consultor Externo", "consultor@parceiro-demo.com", { metaType: "guest", originId: "u-guest", mailAddress: "carla.mendes@empresa-demo.com.br" }), accessLevel: { licenseDisplayName: "Stakeholder", status: "pending" }, lastAccessedDate: "0001-01-01T00:00:00Z", dateCreated: emDias(-10) },
            ],
            continuationToken: "pagina-2",
            totalCount: 4,
          },
        },
  [`GET ${VSSPS}/graph/groups`]: {
    corpo: {
      value: [
        { descriptor: "vssgp.pca", displayName: "Project Collection Administrators", principalName: "[empresa-demo]\\Project Collection Administrators", origin: "vsts" },
        { descriptor: "vssgp.padm", displayName: "Project Administrators", principalName: "[Pagamentos]\\Project Administrators", origin: "vsts" },
        { descriptor: "vssgp.contrib", displayName: "Contributors", principalName: "[Pagamentos]\\Contributors", origin: "vsts" },
        { descriptor: "aadgp.espelho", displayName: "Grupo do Entra", principalName: "[TEAM FOUNDATION]\\Grupo do Entra", origin: "aad" },
        // Grupo "TI" do Entra (g-ti, membros u-ana e u-bruno) aninhado no PCA (#43)
        { descriptor: "aadgp.ti", displayName: "TI", principalName: "[TEAM FOUNDATION]\\TI", origin: "aad", originId: "g-ti" },
      ],
    },
  },
  [`GET ${VSSPS}/graph/Memberships/vssgp.pca`]: { corpo: { value: [{ memberDescriptor: "aad.diego", containerDescriptor: "vssgp.pca" }, { memberDescriptor: "aadgp.ti", containerDescriptor: "vssgp.pca" }] } },
  // Log de auditoria: a API devolve continuationToken mesmo na última página (hasMore: false encerra).
  "GET auditservice.dev.azure.com/empresa-demo/_apis/audit/auditlog": {
    corpo: {
      decoratedAuditLogEntries: [
        { id: "aud-1", timestamp: emDias(-1), actorUPN: "Diego.Rocha@empresa-demo.com.br", actorDisplayName: "Diego Rocha", ipAddress: "198.51.100.9", actionId: "Token.PatCreateEvent", details: "Criou um token de acesso pessoal", area: "Token", category: "create", authenticationMechanism: "UserAuthToken authorizationId: 1111" },
        { id: "aud-2", timestamp: emDias(-2), actorUPN: "ana.souza@empresa-demo.com.br", actionId: "Group.UpdateGroupMembership.Add", details: "Adicionou alguém a um grupo", area: "Group", category: "modify", projectName: "Pagamentos", data: { segredo: "não deve ser copiado" } },
        { id: "aud-3", timestamp: "data-invalida", actorUPN: "x@y.test", actionId: "Git.RepositoryCreated", area: "Git" },
      ],
      continuationToken: "ultimo",
      hasMore: false,
    },
  },
  [`GET ${VSSPS}/graph/Memberships/vssgp.padm`]: { corpo: { value: [{ memberDescriptor: "aad.ana", containerDescriptor: "vssgp.padm" }] } },
  [`GET ${VSSPS}/graph/Memberships/vssgp.contrib`]: {
    corpo: { value: [{ memberDescriptor: "aad.ana" }, { memberDescriptor: "aad.ext" }, { memberDescriptor: "aadgp.espelho" }] },
  },
};

export const rotasGoogle: Rotas = {
  // M7: políticas fictícias do Workspace — 2SV imposta na raiz, mas aceitando qualquer método (ALL), com
  // confiança no dispositivo, sessão de 24 h, senha de 8 caracteres e recuperação de super admin ligada.
  "GET cloudidentity.googleapis.com/v1/policies": {
    corpo: {
      policies: [
        { type: "ADMIN", policyQuery: { orgUnit: "orgUnits/raiz-ficticia" }, setting: { type: "settings/security.two_step_verification_enforcement", value: { enforcedFrom: "2026-01-01T00:00:00Z" } } },
        { type: "ADMIN", policyQuery: { orgUnit: "orgUnits/raiz-ficticia" }, setting: { type: "settings/security.two_step_verification_enforcement_factor", value: { allowedSignInFactorSet: "ALL" } } },
        { type: "ADMIN", policyQuery: { orgUnit: "orgUnits/raiz-ficticia" }, setting: { type: "settings/security.two_step_verification_device_trust", value: { allowTrustingDevice: true } } },
        { type: "ADMIN", policyQuery: { orgUnit: "orgUnits/raiz-ficticia" }, setting: { type: "settings/security.session_controls", value: { webSessionDuration: "86400s" } } },
        { type: "ADMIN", policyQuery: { orgUnit: "orgUnits/raiz-ficticia" }, setting: { type: "settings/security.password", value: { minimumLength: 8, allowedStrength: "STRONG", enforceRequirementsAtLogin: true, allowReuse: false, expirationDuration: "0s" } } },
        { type: "ADMIN", policyQuery: { orgUnit: "orgUnits/raiz-ficticia" }, setting: { type: "settings/security.super_admin_account_recovery", value: { enableAccountRecovery: true } } },
        { type: "SYSTEM", policyQuery: { orgUnit: "orgUnits/raiz-ficticia" }, setting: { type: "settings/security.less_secure_apps", value: { allowLessSecureApps: false } } },
        { type: "ADMIN", policyQuery: { orgUnit: "orgUnits/raiz-ficticia" }, setting: { type: "settings/api_controls.unconfigured_third_party_apps", value: { accessLevel: "BLOCK_ALL" } } },
        { type: "ADMIN", policyQuery: { orgUnit: "orgUnits/raiz-ficticia" }, setting: { type: "settings/gmail.mail_delegation", value: { enableMailDelegation: true } } },
      ],
    },
  },
  "GET admin.googleapis.com/admin/directory/v1/customer/my_customer/devices/mobile": {
    corpo: { mobiledevices: [{ resourceId: "mob-1", model: "Pixel 8", os: "Android 15", type: "ANDROID", status: "APPROVED", lastSync: emDias(-2), email: ["Ana.Souza@empresa-demo.com.br"], encryptionStatus: "Encrypted" }] },
  },
  "GET admin.googleapis.com/admin/directory/v1/customer/my_customer/devices/chromeos": {
    corpo: { chromeosdevices: [{ deviceId: "cros-1", model: "Chromebook", osVersion: "131", status: "ACTIVE", lastSync: emDias(-1), annotatedUser: "diego.rocha@empresa-demo.com.br" }] },
  },
  "POST oauth2.googleapis.com/token": { corpo: { access_token: "token-ficticio-google", expires_in: 3600 } },
  "GET admin.googleapis.com/admin/directory/v1/users": {
    corpo: {
      users: [
        { id: "g-ana", primaryEmail: "ana.souza@empresa-demo.com.br", name: { fullName: "Ana Souza" }, suspended: false, isEnrolledIn2Sv: true, lastLoginTime: dias(1), creationTime: dias(400) },
        { id: "g-diego", primaryEmail: "diego.rocha@empresa-demo.com.br", name: { fullName: "Diego Rocha" }, suspended: false, isEnrolledIn2Sv: true, lastLoginTime: dias(5), creationTime: dias(600) },
        { id: "g-elisa", primaryEmail: "elisa.nunes@empresa-demo.com.br", name: { fullName: "Elisa Nunes" }, suspended: false, isAdmin: true, isEnrolledIn2Sv: false, lastLoginTime: dias(2), creationTime: dias(100) },
      ],
    },
  },
  "GET admin.googleapis.com/admin/directory/v1/groups": { corpo: { groups: [{ id: "grp1", name: "Todos", email: "todos@empresa-demo.com.br" }] } },
  "GET admin.googleapis.com/admin/directory/v1/groups/grp1/members": { corpo: { members: [{ id: "g-ana", type: "USER" }, { id: "g-diego", type: "USER" }, { id: "grupo-x", type: "GROUP" }] } },
  "GET admin.googleapis.com/admin/directory/v1/customer/my_customer/roles": { corpo: { items: [{ roleId: "1", roleName: "_SEED_ADMIN_ROLE", isSuperAdminRole: true }] } },
  "GET admin.googleapis.com/admin/directory/v1/customer/my_customer/roleassignments": { corpo: { items: [{ roleId: "1", assignedTo: "g-elisa", scopeType: "CUSTOMER" }] } },
  "GET admin.googleapis.com/admin/reports/v1/activity/users/all/applications/login": {
    corpo: { items: [{ id: { time: dias(1), uniqueQualifier: "q1", applicationName: "login" }, actor: { email: "diego.rocha@empresa-demo.com.br", profileId: "g-diego" }, ipAddress: "203.0.113.20", events: [{ name: "login_success", type: "login" }] }] },
  },
  "GET admin.googleapis.com/admin/reports/v1/activity/users/all/applications/admin": { corpo: { items: [] } },
};
