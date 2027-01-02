// Escopos do Google Workspace pedidos pelo GovernorWeb. Fonte única: o token e a allowlist
// (validação do signJwt) leem daqui. Toda mudança precisa entrar em docs/permissions.md.

/** Escopos pedidos ao Workspace. Toda mudança aqui precisa entrar em docs/permissions.md. */
export const ESCOPOS_GOOGLE = [
  "https://www.googleapis.com/auth/admin.directory.user.readonly",
  "https://www.googleapis.com/auth/admin.directory.group.readonly",
  "https://www.googleapis.com/auth/admin.directory.group.member.readonly",
  "https://www.googleapis.com/auth/admin.directory.rolemanagement.readonly",
  "https://www.googleapis.com/auth/admin.reports.audit.readonly",
] as const;

/**
 * Escopos de devices (issue #19), pedidos num token SEPARADO: se o administrador ainda não
 * autorizou esses escopos na delegação, só o inventário de devices fica de fora (vira aviso),
 * sem derrubar a coleta de identidade.
 */
export const ESCOPOS_DISPOSITIVOS_GOOGLE = [
  "https://www.googleapis.com/auth/admin.directory.device.mobile.readonly",
  "https://www.googleapis.com/auth/admin.directory.device.chromeos.readonly",
] as const;

/**
 * Escopo da Cloud Identity Policy API (M7, postura do Workspace), também num token SEPARADO: sem a
 * autorização na delegação, só a postura de configuração fica de fora (vira aviso). A Policy API só
 * atende super administrador: o administrador delegado do conector precisa sê-lo para esta parte.
 */
export const ESCOPOS_POLITICAS_GOOGLE = ["https://www.googleapis.com/auth/cloud-identity.policies.readonly"] as const;

/** Todos os escopos que uma asserção de delegação pode pedir. */
export const ESCOPOS_PERMITIDOS_GOOGLE: ReadonlySet<string> = new Set([...ESCOPOS_GOOGLE, ...ESCOPOS_DISPOSITIVOS_GOOGLE, ...ESCOPOS_POLITICAS_GOOGLE]);
