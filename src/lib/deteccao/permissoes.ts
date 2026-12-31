/**
 * Permissões do Graph e do Exchange que dão acesso amplo a dados ou ao diretório (M12).
 * Módulo sem dependências: usado pelo conector Microsoft (na coleta) e pelas regras de detecção.
 */
export const PERMISSOES_ALTAS = [
  "Mail.Read",
  "Mail.ReadWrite",
  "Mail.Send",
  "MailboxSettings.ReadWrite",
  "Files.Read.All",
  "Files.ReadWrite.All",
  "Sites.Read.All",
  "Sites.ReadWrite.All",
  "Sites.FullControl.All",
  "Directory.ReadWrite.All",
  "User.ReadWrite.All",
  "RoleManagement.ReadWrite.Directory",
  "AppRoleAssignment.ReadWrite.All",
  "Application.ReadWrite.All",
  "full_access_as_app",
  "full_access_as_user",
  "EWS.AccessAsUser.All",
] as const;

const CANONICAS = new Map(PERMISSOES_ALTAS.map((p) => [p.toLowerCase(), p]));

/**
 * Permissões altas presentes num texto de consentimento ou de concessão, avaliado inteiro (sem
 * corte de tamanho). O Graph descreve a mudança como "[[antes]] => [[depois]]": só o lado novo conta,
 * para um consentimento incremental não ser julgado pelo que já existia. Compara termos inteiros
 * (`Mail.ReadBasic` não é `Mail.Read`).
 */
export function permissoesAltasEm(valor: string | null | undefined): string[] {
  if (!valor) return [];
  const novo = valor.includes("=>") ? valor.slice(valor.lastIndexOf("=>") + 2) : valor;
  const achadas = new Set<string>();
  for (const termo of novo.split(/[\s,;[\]"']+/)) {
    const canonica = CANONICAS.get(termo.trim().toLowerCase());
    if (canonica) achadas.add(canonica);
  }
  return [...achadas];
}
