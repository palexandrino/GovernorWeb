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

/** Todos os escopos que uma asserção de delegação pode pedir. */
export const ESCOPOS_PERMITIDOS_GOOGLE: ReadonlySet<string> = new Set([...ESCOPOS_GOOGLE, ...ESCOPOS_DISPOSITIVOS_GOOGLE]);
