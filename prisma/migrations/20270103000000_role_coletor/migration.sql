-- v0.2.0-alpha.9 — role própria do coletor (issue #52, resíduo da exceção E1)
--
-- Até aqui a web e o coletor usavam a mesma role (governorweb_app). Quem comprometesse a web
-- herdava a escrita dos dados coletados, a fila de coletas e o registro da âncora externa; quem
-- comprometesse o coletor herdava membros, MFA, sessões e tokens de API.
--
-- Agora:
--   governorweb_app      (web)     lê os dados coletados, enfileira coletas (em nome próprio),
--                                  cadastra conectores e o agendamento, membros, MFA, retenção e
--                                  tokens. Não cria nem altera dados coletados nem o estado de
--                                  coletas e conectores, não reivindica coletas e não chama as
--                                  funções do coletor. Continua podendo APAGAR um conector (com os
--                                  dados dele, em cascata) e fixar o vínculo conta → pessoa.
--   governorweb_coletor  (coletor) lê o que a coleta precisa, grava os dados coletados, reivindica
--                                  e encerra coletas, aplica retenção, heartbeat e âncora. Não lê
--                                  MFA, sessões nem tokens, e não altera membros nem conectores
--                                  (só o estado da última coleta).
--
-- As policies de RLS sem "TO" valem para as duas roles: o isolamento por organização continua o mesmo.
-- A role é criada por infra/db/00-roles.sql, que roda antes das migrações.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'governorweb_coletor') THEN
    RAISE EXCEPTION 'role governorweb_coletor ausente: rode infra/db/00-roles.sql (versão 0.2.0-alpha.9) antes das migrações';
  END IF;
END $$;

-- ─── Web: perde a escrita dos dados coletados e as funções do coletor ───────────

REVOKE INSERT, UPDATE, DELETE ON
  public.pessoa,
  public.grupo, public.conta_grupo, public.papel_atribuido, public.licenca,
  public.aplicativo, public.credencial_aplicativo, public.dispositivo, public.dispositivo_conta
FROM governorweb_app;
REVOKE INSERT, UPDATE ON public.constatacao FROM governorweb_app;
REVOKE INSERT ON public.evento FROM governorweb_app;
-- Conta: a web só fixa o vínculo com a pessoa (tela de identidade); o resto vem da coleta.
REVOKE INSERT, UPDATE, DELETE ON public.conta FROM governorweb_app;
GRANT UPDATE (pessoa_id, pessoa_fixada) ON public.conta TO governorweb_app;
-- Coleta: a web só enfileira, com as colunas do pedido e em nome do próprio operador (o estado,
-- as datas e o resumo nascem no padrão e só o coletor muda). A agendada nasce pela função do banco.
REVOKE INSERT, UPDATE, DELETE ON public.coleta FROM governorweb_app;
GRANT INSERT (organizacao_id, conector_id, solicitada_por, modo, origem) ON public.coleta TO governorweb_app;
CREATE POLICY coleta_pedido_web ON public.coleta AS RESTRICTIVE FOR INSERT TO governorweb_app
  WITH CHECK (solicitada_por = public.app_operador_atual() AND origem = 'MANUAL' AND public.app_eh_admin());

-- Conector: a web cadastra e agenda; estado, última coleta e último erro são do coletor (a janela
-- da coleta seguinte parte da última coleta: adiantá-la abriria uma lacuna na timeline).
REVOKE INSERT, UPDATE ON public.conector FROM governorweb_app;
GRANT INSERT (organizacao_id, tipo, nome, identificador_externo, configuracao) ON public.conector TO governorweb_app;
GRANT UPDATE (agendamento_horas, agendado_por, agendado_em) ON public.conector TO governorweb_app;

REVOKE EXECUTE ON FUNCTION
  public.coleta_reivindicar(),
  public.coleta_agendar_vencidas(),
  public.coleta_aplicar_retencao(),
  public.coletor_heartbeat(text, text),
  public.evento_garantir_particao(timestamptz),
  public.evento_aplicar_retencao(),
  public.evento_aplicar_retencao_todas(),
  public.evento_contar_logins_legados(text[], timestamptz),
  public.auditoria_cabecas(),
  public.auditoria_ancora_registrar(uuid, bigint, bytea, text[])
FROM governorweb_app;

-- ─── Coletor: só o que a coleta, a retenção e a âncora usam ─────────────────────

-- Contexto e autoria: conector, coleta e se o autor do agendamento ainda é ADMIN.
GRANT SELECT ON public.membro, public.conector, public.coleta TO governorweb_coletor;
GRANT UPDATE (estado, ultima_coleta_em, ultimo_erro) ON public.conector TO governorweb_coletor;
GRANT UPDATE (estado, iniciada_em, concluida_em, tentativas, resumo, erro) ON public.coleta TO governorweb_coletor;

-- Dados coletados. Na conta, o coletor não mexe em pessoa_fixada: o vínculo manual é da web.
GRANT SELECT, INSERT, UPDATE ON public.pessoa TO governorweb_coletor;
GRANT SELECT, INSERT ON public.conta TO governorweb_coletor;
GRANT UPDATE (login, nome_exibicao, tipo, habilitada, ultimo_login_em, email, matricula, departamento, cargo,
  criada_na_origem_em, mfa_registrado, mfa_resistente_phishing, mfa_metodos, dados, coletada_em, removida_em, pessoa_id)
  ON public.conta TO governorweb_coletor;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.grupo, public.conta_grupo, public.papel_atribuido, public.licenca,
  public.aplicativo, public.credencial_aplicativo, public.dispositivo, public.dispositivo_conta
TO governorweb_coletor;
GRANT SELECT, INSERT, UPDATE ON public.constatacao TO governorweb_coletor;
-- Evento: só grava (createMany). A timeline é lida pela web; a contagem de logins legados da
-- postura e a retenção passam por funções do banco.
GRANT INSERT ON public.evento TO governorweb_coletor;

-- Trilha de auditoria: registra a coleta e lê os registros brutos para recalcular a cadeia (âncora).
GRANT SELECT, INSERT ON public.registro_auditoria TO governorweb_coletor;

-- Cada role só registra as próprias ações (lista de permissão), em nome do operador do contexto
-- (ou de ninguém): o coletor não forja ação do painel (ex.: token revogado), a web não forja coleta
-- concluída nem autorização de tenant, e só a role dona (operador da plataforma e funções do banco)
-- registra autorização e a revogação automática de token. A lista acompanha ACOES_AUDITORIA
-- (src/lib/auditoria.ts); um teste de banco confere que cada ação tem exatamente um dono.
ALTER TABLE public.registro_auditoria
  ADD CONSTRAINT registro_auditoria_acao_formato CHECK (acao ~ '^[A-Z][A-Z_]*$');
DROP POLICY auditoria_insercao ON public.registro_auditoria;
CREATE POLICY auditoria_insercao_web ON public.registro_auditoria FOR INSERT TO governorweb_app
  WITH CHECK (
    organizacao_id = public.app_org_atual()
    AND (operador_id IS NULL OR operador_id = public.app_operador_atual())
    AND acao IN (
      'ORGANIZACAO_SELECIONADA',
      'CONECTOR_CRIADO', 'CONECTOR_RECUSADO', 'CONECTOR_AGENDAMENTO_ALTERADO', 'CONECTOR_REMOVIDO',
      'COLETA_SOLICITADA', 'PESSOA_VINCULADA', 'ACESSO_TIMELINE_ALTERADO', 'RETENCAO_ALTERADA',
      'TIMELINE_CONSULTADA', 'EXPORTACAO_GERADA', 'TOKEN_API_CRIADO', 'TOKEN_API_REVOGADO', 'METRICAS_CONSULTADAS'
    )
  );
CREATE POLICY auditoria_insercao_coletor ON public.registro_auditoria FOR INSERT TO governorweb_coletor
  WITH CHECK (
    organizacao_id = public.app_org_atual()
    AND (operador_id IS NULL OR operador_id = public.app_operador_atual())
    AND acao IN ('COLETA_CONCLUIDA', 'COLETA_FALHOU', 'CONECTOR_TESTADO')
  );
CREATE POLICY auditoria_insercao_dona ON public.registro_auditoria FOR INSERT TO governorweb_owner
  WITH CHECK (organizacao_id = public.app_org_atual() AND acao IN ('IDENTIFICADOR_AUTORIZADO', 'IDENTIFICADOR_REVOGADO', 'TOKEN_API_REVOGADO'));

-- Vínculo manual conta → pessoa: decisão de um ADMIN pela web. O coletor não cria conta já fixada
-- nem troca a pessoa de uma conta fixada (o grant por coluna não basta: pessoa_id é dele também).
CREATE FUNCTION public.conta_proteger_vinculo_fixado() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  BEGIN
    IF current_user = 'governorweb_coletor' THEN
      IF TG_OP = 'INSERT' AND NEW.pessoa_fixada THEN
        RAISE EXCEPTION 'o coletor não cria conta com vínculo fixado' USING ERRCODE = '42501';
      END IF;
      IF TG_OP = 'UPDATE' AND OLD.pessoa_fixada AND NEW.pessoa_id IS DISTINCT FROM OLD.pessoa_id THEN
        RAISE EXCEPTION 'o coletor não altera o vínculo fixado por um administrador' USING ERRCODE = '42501';
      END IF;
    END IF;
    RETURN NEW;
  END $$;
REVOKE EXECUTE ON FUNCTION public.conta_proteger_vinculo_fixado() FROM PUBLIC;
CREATE TRIGGER conta_proteger_vinculo_fixado BEFORE INSERT OR UPDATE OF pessoa_id, pessoa_fixada ON public.conta
  FOR EACH ROW EXECUTE FUNCTION public.conta_proteger_vinculo_fixado();

-- Autorização de tenants, domínios e organizações do DevOps (a policy existente é só da web).
GRANT SELECT ON public.identificador_autorizado TO governorweb_coletor;
CREATE POLICY identificador_autorizado_leitura_coletor ON public.identificador_autorizado FOR SELECT TO governorweb_coletor
  USING (organizacao_id = public.app_org_atual());

GRANT EXECUTE ON FUNCTION
  public.app_org_atual(),
  public.app_operador_atual(),
  public.app_eh_admin(),
  public.app_pode_ver_timeline(),
  public.auditoria_texto_canonico(public.registro_auditoria),
  public.auditoria_encadear(),
  public.recusar_alteracao_de_log(),
  public.coleta_reivindicar(),
  public.coleta_agendar_vencidas(),
  public.coleta_aplicar_retencao(),
  public.coletor_heartbeat(text, text),
  public.evento_garantir_particao(timestamptz),
  public.evento_aplicar_retencao(),
  public.evento_aplicar_retencao_todas(),
  public.evento_contar_logins_legados(text[], timestamptz),
  public.auditoria_cabecas(),
  public.auditoria_ancora_registrar(uuid, bigint, bytea, text[])
TO governorweb_coletor;
