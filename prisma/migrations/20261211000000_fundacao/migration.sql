-- GovernorWeb — Fase 0: fundação do banco
--
-- Princípios:
--  * Toda tabela com dado de organização tem Row-Level Security com FORCE.
--  * O contexto vem de duas variáveis de sessão, definidas por transação pela aplicação:
--      app.org_id       organização ativa
--      app.operador_id  operador autenticado
--    Sem contexto, as políticas não devolvem nenhuma linha (falha fechada).
--  * Toda função tem search_path fixo e nomes qualificados: uma tabela temporária
--    com o mesmo nome não consegue mascarar objetos do schema public.
--  * Os logs (auditoria e segurança) são append-only. O hash da cadeia de auditoria
--    é calculado pelo banco, não pela aplicação.

-- ─── Funções de contexto ─────────────────────────────────────────────────────

CREATE FUNCTION public.app_org_atual() RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT NULLIF(current_setting('app.org_id', true), '')::uuid $$;

CREATE FUNCTION public.app_operador_atual() RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT NULLIF(current_setting('app.operador_id', true), '')::uuid $$;

-- ─── Tabelas ─────────────────────────────────────────────────────────────────

CREATE TABLE public.organizacao (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome       text NOT NULL CHECK (char_length(nome) BETWEEN 1 AND 200),
  criada_em  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.operador (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provedor         text NOT NULL CHECK (provedor IN ('ENTRA', 'GOOGLE')),
  sujeito_externo  text NOT NULL CHECK (char_length(sujeito_externo) BETWEEN 1 AND 255),
  email            text NOT NULL CHECK (email = lower(email) AND char_length(email) <= 320),
  nome             text NOT NULL CHECK (char_length(nome) <= 200),
  -- Incrementada no logout e na revogação: invalida todos os JWTs emitidos antes.
  sessao_versao    integer NOT NULL DEFAULT 1,
  ultimo_login_em  timestamptz,
  criado_em        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provedor, sujeito_externo)
);

-- Segundo fator em tabela própria: só o próprio operador enxerga a sua linha.
CREATE TABLE public.operador_mfa (
  operador_id      uuid PRIMARY KEY REFERENCES public.operador (id) ON DELETE CASCADE,
  segredo_cifrado  text NOT NULL,
  ativo            boolean NOT NULL DEFAULT false,
  -- Último passo de tempo TOTP aceito: impede reutilizar o mesmo código (replay).
  ultimo_passo     bigint,
  atualizado_em    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.membro (
  organizacao_id  uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE CASCADE,
  operador_id     uuid NOT NULL REFERENCES public.operador (id) ON DELETE CASCADE,
  papel           text NOT NULL CHECK (papel IN ('ADMIN', 'LEITOR')),
  criado_em       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organizacao_id, operador_id)
);
CREATE INDEX membro_operador_idx ON public.membro (operador_id);

CREATE TABLE public.conector (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id        uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE CASCADE,
  tipo                  text NOT NULL CHECK (tipo IN ('MICROSOFT', 'GOOGLE', 'AZURE_DEVOPS', 'AD_ONPREM')),
  nome                  text NOT NULL CHECK (char_length(nome) BETWEEN 1 AND 200),
  identificador_externo text NOT NULL CHECK (char_length(identificador_externo) BETWEEN 1 AND 255),
  estado                text NOT NULL DEFAULT 'PENDENTE' CHECK (estado IN ('PENDENTE', 'ATIVO', 'ERRO', 'DESATIVADO')),
  ultima_coleta_em      timestamptz,
  criado_em             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organizacao_id, tipo, identificador_externo),
  -- Permite chaves estrangeiras compostas que amarram filhos à mesma organização.
  UNIQUE (organizacao_id, id)
);

CREATE TABLE public.pessoa (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id   uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE CASCADE,
  nome_exibicao    text NOT NULL CHECK (char_length(nome_exibicao) <= 300),
  email_principal  text CHECK (email_principal IS NULL OR email_principal = lower(email_principal)),
  matricula        text,
  situacao         text NOT NULL DEFAULT 'DESCONHECIDA' CHECK (situacao IN ('ATIVA', 'INATIVA', 'DESLIGADA', 'DESCONHECIDA')),
  criada_em        timestamptz NOT NULL DEFAULT now(),
  atualizada_em    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organizacao_id, id)
);
CREATE INDEX pessoa_email_idx ON public.pessoa (organizacao_id, email_principal);

CREATE TABLE public.conta (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id   uuid NOT NULL,
  conector_id      uuid NOT NULL,
  pessoa_id        uuid,
  id_externo       text NOT NULL CHECK (char_length(id_externo) BETWEEN 1 AND 255),
  login            text,
  nome_exibicao    text,
  tipo             text NOT NULL CHECK (tipo IN ('USUARIO', 'CONVIDADO', 'SERVICO', 'APLICACAO')),
  habilitada       boolean,
  ultimo_login_em  timestamptz,
  dados            jsonb NOT NULL DEFAULT '{}'::jsonb,
  coletada_em      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conector_id, id_externo),
  -- Conta, conector e pessoa sempre da mesma organização.
  FOREIGN KEY (organizacao_id, conector_id) REFERENCES public.conector (organizacao_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organizacao_id, pessoa_id) REFERENCES public.pessoa (organizacao_id, id) ON DELETE SET NULL (pessoa_id)
);
CREATE INDEX conta_pessoa_idx ON public.conta (organizacao_id, pessoa_id);

CREATE TABLE public.registro_auditoria (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE RESTRICT,
  seq             bigint NOT NULL,
  criado_em       timestamptz NOT NULL,
  operador_id     uuid REFERENCES public.operador (id) ON DELETE RESTRICT,
  acao            text NOT NULL CHECK (char_length(acao) BETWEEN 1 AND 100),
  alvo_tipo       text CHECK (char_length(alvo_tipo) <= 100),
  alvo_id         text CHECK (char_length(alvo_id) <= 255),
  detalhes        jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip              inet,
  hash_anterior   bytea NOT NULL,
  hash            bytea NOT NULL,
  UNIQUE (organizacao_id, seq)
);
CREATE INDEX registro_auditoria_alvo_idx ON public.registro_auditoria (organizacao_id, alvo_tipo, alvo_id);

-- Eventos de segurança da plataforma que acontecem antes de haver organização
-- (login, login negado, MFA). Append-only; a aplicação só insere.
CREATE TABLE public.evento_seguranca (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  criado_em    timestamptz NOT NULL DEFAULT clock_timestamp(),
  tipo         text NOT NULL CHECK (tipo IN (
                 'LOGIN', 'LOGIN_NEGADO', 'LOGOUT',
                 'TOTP_CONFIGURACAO_INICIADA', 'TOTP_ATIVADO', 'TOTP_VALIDADO', 'TOTP_FALHOU', 'TOTP_BLOQUEADO',
                 'SESSAO_EXPIRADA', 'SESSAO_REVOGADA')),
  operador_id  uuid REFERENCES public.operador (id) ON DELETE RESTRICT,
  provedor     text CHECK (provedor IN ('ENTRA', 'GOOGLE')),
  detalhes     jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(detalhes) <= 4096)
);
CREATE INDEX evento_seguranca_operador_idx ON public.evento_seguranca (operador_id, criado_em);

-- ─── Logs append-only ────────────────────────────────────────────────────────

CREATE FUNCTION public.recusar_alteracao_de_log() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION '% é somente inserção (% recusado)', TG_TABLE_NAME, TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END;
  $$;

CREATE TRIGGER registro_auditoria_imutavel
  BEFORE UPDATE OR DELETE ON public.registro_auditoria
  FOR EACH ROW EXECUTE FUNCTION public.recusar_alteracao_de_log();
CREATE TRIGGER registro_auditoria_sem_truncate
  BEFORE TRUNCATE ON public.registro_auditoria
  FOR EACH STATEMENT EXECUTE FUNCTION public.recusar_alteracao_de_log();

CREATE TRIGGER evento_seguranca_imutavel
  BEFORE UPDATE OR DELETE ON public.evento_seguranca
  FOR EACH ROW EXECUTE FUNCTION public.recusar_alteracao_de_log();
CREATE TRIGGER evento_seguranca_sem_truncate
  BEFORE TRUNCATE ON public.evento_seguranca
  FOR EACH STATEMENT EXECUTE FUNCTION public.recusar_alteracao_de_log();

-- ─── Cadeia de hash do log de auditoria ──────────────────────────────────────

-- Texto canônico, versionado. to_jsonb preserva a diferença entre NULL e '',
-- e o ip entra com a máscara.
CREATE FUNCTION public.auditoria_texto_canonico(r public.registro_auditoria) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT jsonb_build_array(
      'gw-auditoria-v1',
      r.id::text,
      r.organizacao_id::text,
      r.seq,
      to_char(r.criado_em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      to_jsonb(r.operador_id),
      r.acao,
      to_jsonb(r.alvo_tipo),
      to_jsonb(r.alvo_id),
      r.detalhes,
      to_jsonb(r.ip::text)
    )::text
  $$;

CREATE FUNCTION public.auditoria_encadear() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    ultimo public.registro_auditoria%ROWTYPE;
  BEGIN
    -- Serializa as inserções da mesma organização para que a cadeia não bifurque.
    PERFORM pg_advisory_xact_lock(hashtextextended('auditoria:' || NEW.organizacao_id::text, 0));

    SELECT * INTO ultimo
      FROM public.registro_auditoria
     WHERE organizacao_id = NEW.organizacao_id
     ORDER BY seq DESC
     LIMIT 1;

    -- Valores vindos da aplicação são ignorados: o banco define id, sequência, horário e hashes.
    NEW.id := gen_random_uuid();
    NEW.seq := COALESCE(ultimo.seq, 0) + 1;
    NEW.criado_em := clock_timestamp();
    NEW.hash_anterior := COALESCE(ultimo.hash, '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea);
    NEW.hash := sha256(NEW.hash_anterior || convert_to(public.auditoria_texto_canonico(NEW), 'UTF8'));
    RETURN NEW;
  END;
  $$;

CREATE TRIGGER registro_auditoria_encadear
  BEFORE INSERT ON public.registro_auditoria
  FOR EACH ROW EXECUTE FUNCTION public.auditoria_encadear();

-- Recalcula a cadeia da organização ativa. Devolve a primeira sequência divergente,
-- ou NULL quando íntegra. Com âncora externa (p_seq_esperado, p_hash_esperado),
-- também detecta registros apagados do fim da cadeia (devolve p_seq_esperado).
CREATE FUNCTION public.auditoria_verificar_cadeia(p_seq_esperado bigint DEFAULT NULL, p_hash_esperado bytea DEFAULT NULL)
  RETURNS bigint
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    r public.registro_auditoria%ROWTYPE;
    esperado_anterior bytea := '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea;
    esperado_seq bigint := 1;
    hash_na_ancora bytea;
  BEGIN
    FOR r IN
      SELECT * FROM public.registro_auditoria WHERE organizacao_id = public.app_org_atual() ORDER BY seq
    LOOP
      IF r.seq <> esperado_seq
         OR r.hash_anterior <> esperado_anterior
         OR r.hash <> sha256(r.hash_anterior || convert_to(public.auditoria_texto_canonico(r), 'UTF8')) THEN
        RETURN r.seq;
      END IF;
      IF r.seq = p_seq_esperado THEN
        hash_na_ancora := r.hash;
      END IF;
      esperado_anterior := r.hash;
      esperado_seq := esperado_seq + 1;
    END LOOP;

    IF p_seq_esperado IS NOT NULL AND (hash_na_ancora IS NULL OR hash_na_ancora <> p_hash_esperado) THEN
      RETURN p_seq_esperado;
    END IF;
    RETURN NULL;
  END;
  $$;

-- Cabeça da cadeia da organização ativa, para exportar a um armazenamento imutável (âncora).
CREATE FUNCTION public.auditoria_cabeca(OUT seq bigint, OUT hash bytea)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT r.seq, r.hash FROM public.registro_auditoria r
     WHERE r.organizacao_id = public.app_org_atual()
     ORDER BY r.seq DESC LIMIT 1
  $$;

-- ─── Funções privilegiadas (SECURITY DEFINER, search_path fixo) ─────────────

-- Login: cria o operador pelo par (provedor, sujeito) ou atualiza só nome e último login.
-- O e-mail de um operador existente NÃO é sobrescrito por aqui.
CREATE FUNCTION public.operador_registrar_login(p_provedor text, p_sujeito text, p_email text, p_nome text)
  RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    IF p_provedor NOT IN ('ENTRA', 'GOOGLE')
       OR p_sujeito IS NULL OR char_length(p_sujeito) NOT BETWEEN 1 AND 255
       OR p_sujeito !~ '^[A-Za-z0-9._-]+$'
       OR p_email IS NULL OR char_length(p_email) NOT BETWEEN 3 AND 320 THEN
      RAISE EXCEPTION 'dados de login inválidos' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    INSERT INTO public.operador (provedor, sujeito_externo, email, nome, ultimo_login_em)
    VALUES (p_provedor, p_sujeito, lower(p_email), left(COALESCE(p_nome, ''), 200), now())
    ON CONFLICT (provedor, sujeito_externo) DO UPDATE
      SET nome = EXCLUDED.nome, ultimo_login_em = now()
    RETURNING id INTO v_id;
    RETURN v_id;
  END;
  $$;

-- Verdadeiro se o operador atual é ADMIN da organização ativa.
-- SECURITY DEFINER para ler `membro` sem recursão nas políticas de RLS.
CREATE FUNCTION public.app_eh_admin() RETURNS boolean
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.membro m
       WHERE m.organizacao_id = public.app_org_atual()
         AND m.operador_id = public.app_operador_atual()
         AND m.papel = 'ADMIN'
    )
  $$;

-- Revoga todas as sessões do operador atual (logout em todos os lugares).
CREATE FUNCTION public.operador_revogar_sessoes() RETURNS void
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    UPDATE public.operador SET sessao_versao = sessao_versao + 1 WHERE id = public.app_operador_atual()
  $$;

-- ─── Row-Level Security ──────────────────────────────────────────────────────

ALTER TABLE public.organizacao        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organizacao        FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.operador           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operador           FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.operador_mfa       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operador_mfa       FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.membro             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.membro             FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.conector           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conector           FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.pessoa             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pessoa             FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.conta              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conta              FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.registro_auditoria ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registro_auditoria FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.evento_seguranca   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evento_seguranca   FORCE  ROW LEVEL SECURITY;

-- Organização: visível se for a ativa ou se o operador for membro dela.
CREATE POLICY organizacao_leitura ON public.organizacao FOR SELECT
  USING (
    id = public.app_org_atual()
    OR EXISTS (SELECT 1 FROM public.membro m WHERE m.organizacao_id = organizacao.id AND m.operador_id = public.app_operador_atual())
  );

-- Operador: o próprio, ou quem é membro da organização ativa.
CREATE POLICY operador_leitura ON public.operador FOR SELECT
  USING (
    id = public.app_operador_atual()
    OR EXISTS (SELECT 1 FROM public.membro m WHERE m.operador_id = operador.id AND m.organizacao_id = public.app_org_atual())
  );
CREATE POLICY operador_atualiza_a_si ON public.operador FOR UPDATE
  USING (id = public.app_operador_atual())
  WITH CHECK (id = public.app_operador_atual());

-- MFA: só o próprio operador, nunca co-membros.
CREATE POLICY operador_mfa_proprio ON public.operador_mfa FOR ALL
  USING (operador_id = public.app_operador_atual())
  WITH CHECK (operador_id = public.app_operador_atual());

-- Membro: leitura das próprias associações ou das da organização ativa;
-- escrita só por ADMIN da organização ativa.
CREATE POLICY membro_leitura ON public.membro FOR SELECT
  USING (organizacao_id = public.app_org_atual() OR operador_id = public.app_operador_atual());
CREATE POLICY membro_insercao ON public.membro FOR INSERT
  WITH CHECK (organizacao_id = public.app_org_atual() AND public.app_eh_admin());
CREATE POLICY membro_atualizacao ON public.membro FOR UPDATE
  USING (organizacao_id = public.app_org_atual() AND public.app_eh_admin())
  WITH CHECK (organizacao_id = public.app_org_atual() AND public.app_eh_admin());
CREATE POLICY membro_remocao ON public.membro FOR DELETE
  USING (organizacao_id = public.app_org_atual() AND public.app_eh_admin());

CREATE POLICY conector_org ON public.conector FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY pessoa_org ON public.pessoa FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY conta_org ON public.conta FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());

CREATE POLICY auditoria_leitura ON public.registro_auditoria FOR SELECT
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY auditoria_insercao ON public.registro_auditoria FOR INSERT
  WITH CHECK (organizacao_id = public.app_org_atual());

-- Evento de segurança: a aplicação insere; só pode atribuir o evento ao operador
-- do contexto ou a nenhum (ex.: login negado). Leitura fica para uma tela de admin futura.
CREATE POLICY evento_seguranca_insercao ON public.evento_seguranca FOR INSERT
  WITH CHECK (operador_id IS NULL OR operador_id = public.app_operador_atual());

-- Políticas da role dona (governorweb_owner). Ela nunca é usada pela aplicação:
-- serve às migrações, ao bootstrap e às funções SECURITY DEFINER acima.
-- Nas tabelas com dados coletados (conector, pessoa, conta, auditoria) nem a dona passa sem contexto.
CREATE POLICY organizacao_dona ON public.organizacao FOR ALL TO governorweb_owner USING (true) WITH CHECK (true);
CREATE POLICY operador_dona ON public.operador FOR ALL TO governorweb_owner USING (true) WITH CHECK (true);
CREATE POLICY membro_dona ON public.membro FOR ALL TO governorweb_owner USING (true) WITH CHECK (true);

-- ─── Privilégios da aplicação ────────────────────────────────────────────────

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

GRANT SELECT ON public.organizacao TO governorweb_app;
GRANT SELECT ON public.operador TO governorweb_app;
GRANT UPDATE (nome) ON public.operador TO governorweb_app;
GRANT SELECT, INSERT, UPDATE ON public.operador_mfa TO governorweb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.membro, public.conector, public.pessoa, public.conta TO governorweb_app;
GRANT SELECT, INSERT ON public.registro_auditoria TO governorweb_app;
GRANT INSERT ON public.evento_seguranca TO governorweb_app;

GRANT EXECUTE ON FUNCTION
  public.app_org_atual(),
  public.app_operador_atual(),
  public.app_eh_admin(),
  public.auditoria_texto_canonico(public.registro_auditoria),
  public.auditoria_encadear(),
  public.recusar_alteracao_de_log(),
  public.auditoria_verificar_cadeia(bigint, bytea),
  public.auditoria_cabeca(),
  public.operador_registrar_login(text, text, text, text),
  public.operador_revogar_sessoes()
TO governorweb_app;
