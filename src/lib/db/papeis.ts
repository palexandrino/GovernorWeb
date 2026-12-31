/**
 * Roles do PostgreSQL por processo (issue #52). A web usa governorweb_app; o coletor e os comandos
 * que rodam no container dele (verificação da auditoria) usam governorweb_coletor.
 */
export const ROLE_WEB = "governorweb_app";
export const ROLE_COLETOR = "governorweb_coletor";

export class ErroRoleColetor extends Error {}

/** Recusa seguir com outra role: com a da web, o coletor não teria as funções dele e a separação não valeria. */
export function conferirRoleColetor(role: string): void {
  if (role !== ROLE_COLETOR) {
    throw new ErroRoleColetor(`conectado ao banco como "${role}"; a DATABASE_URL do coletor precisa usar a role ${ROLE_COLETOR} (veja coletor.env.example)`);
  }
}
