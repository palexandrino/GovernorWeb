-- GovernorWeb — log de auditoria do Azure DevOps na timeline (issue #43).
-- Nova fonte de evento. Em tabela particionada, a restrição vale para todas as partições.
ALTER TABLE public.evento DROP CONSTRAINT evento_fonte_check;
ALTER TABLE public.evento ADD CONSTRAINT evento_fonte_check
  CHECK (fonte IN ('ENTRA_LOGIN', 'ENTRA_AUDITORIA', 'GOOGLE_LOGIN', 'GOOGLE_ADMIN', 'DEVOPS_AUDITORIA'));
