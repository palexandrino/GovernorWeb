-- Revisão de acesso (M5, v0.3.0-alpha.3).
--
-- Campanha aberta por um ADMIN sobre um escopo (contas privilegiadas, convidados, um conector ou
-- inativas há 90 dias). Ao abrir, o banco congela uma foto de cada conta do escopo (login, fonte,
-- roles privilegiadas, MFA, último login): é a evidência, e não muda se a conta mudar ou sumir.
-- A decisão (manter ou revogar) é do ADMIN, em nome próprio, nunca sobre o próprio acesso, e só com a
-- campanha aberta. Encerrar torna tudo definitivo. Revogar é recomendação: nada é escrito no tenant.
--
-- Quem faz o quê:
--  * web: lê; decide (grant só nas colunas da decisão); abre e encerra pelas funções abaixo, que
--    conferem ADMIN. A web não insere a campanha nem os itens: a foto sai do banco, não da aplicação.
--  * coletor: nada.
--  * dona: só dentro das funções (SECURITY DEFINER), na organização do contexto.

CREATE TABLE public.revisao_acesso (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE CASCADE,
  nome            text NOT NULL CHECK (char_length(nome) BETWEEN 3 AND 120),
  escopo          text NOT NULL CHECK (escopo IN ('PRIVILEGIADAS', 'CONVIDADOS', 'CONECTOR', 'INATIVAS_90D')),
  -- Sem FK: a campanha (evidência) continua existindo se o conector for removido.
  conector_id     uuid,
  conector_nome   text CHECK (char_length(conector_nome) <= 200),
  prazo_em        timestamptz NOT NULL,
  estado          text NOT NULL DEFAULT 'ABERTA' CHECK (estado IN ('ABERTA', 'ENCERRADA')),
  criada_por      uuid NOT NULL REFERENCES public.operador (id),
  criada_em       timestamptz NOT NULL DEFAULT now(),
  encerrada_por   uuid REFERENCES public.operador (id),
  encerrada_em    timestamptz,
  UNIQUE (organizacao_id, id),
  CHECK (escopo <> 'CONECTOR' OR conector_id IS NOT NULL),
  CHECK ((estado = 'ENCERRADA') = (encerrada_em IS NOT NULL AND encerrada_por IS NOT NULL))
);
CREATE INDEX revisao_acesso_org_idx ON public.revisao_acesso (organizacao_id, criada_em DESC);

CREATE TABLE public.revisao_item (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id    uuid NOT NULL,
  revisao_id        uuid NOT NULL,
  -- Foto da conta no momento da abertura (sem FK: a evidência sobrevive à remoção da conta).
  conta_id          uuid NOT NULL,
  conector_id       uuid NOT NULL,
  pessoa_id         uuid,
  conector_nome     text NOT NULL CHECK (char_length(conector_nome) <= 200),
  conta_login       text NOT NULL CHECK (char_length(conta_login) <= 320),
  conta_email       text CHECK (char_length(conta_email) <= 320),
  conta_nome        text CHECK (char_length(conta_nome) <= 300),
  tipo_conta        text NOT NULL CHECK (char_length(tipo_conta) <= 30),
  habilitada        boolean,
  mfa_registrado    boolean,
  ultimo_login_em   timestamptz,
  -- Até 30 roles, com id e escopo inteiros (a conferência da revogação compara a chave completa).
  -- Mais de 30: a lista é cortada e papeis_truncados fica true; a tela não dá a revogação por
  -- aplicada enquanto a conta tiver qualquer role privilegiada.
  papeis            jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(papeis) = 'array' AND pg_column_size(papeis) <= 65536),
  papeis_truncados  boolean NOT NULL DEFAULT false,
  decisao           text NOT NULL DEFAULT 'PENDENTE' CHECK (decisao IN ('PENDENTE', 'MANTER', 'REVOGAR', 'SEM_DECISAO')),
  decidida_por      uuid REFERENCES public.operador (id),
  decidida_em       timestamptz,
  justificativa     text CHECK (char_length(justificativa) <= 500),
  UNIQUE (revisao_id, conta_id),
  FOREIGN KEY (organizacao_id, revisao_id) REFERENCES public.revisao_acesso (organizacao_id, id) ON DELETE CASCADE,
  -- Revogar pede o motivo (o que tirar e por quê): é o que o dono do sistema vai executar.
  CONSTRAINT revisao_item_revogar_motivo CHECK (decisao <> 'REVOGAR' OR char_length(btrim(coalesce(justificativa, ''))) >= 5),
  CHECK ((decisao IN ('MANTER', 'REVOGAR')) = (decidida_por IS NOT NULL AND decidida_em IS NOT NULL))
);
CREATE INDEX revisao_item_revisao_idx ON public.revisao_item (organizacao_id, revisao_id);

-- ─── Decisão: campanha aberta, em nome próprio, nunca sobre o próprio acesso ─────────────────────
-- Roda como quem atualiza (a web): lê a campanha, o próprio operador e as contas pela RLS.
--
-- "Próprio acesso" (segregação de funções), por qualquer um destes caminhos:
--  * identidade forte: a conta do tenant cujo id é o do login do operador (oid do Entra, sub do
--    Google), sem depender de e-mail;
--  * e-mail do operador igual ao login ou e-mail de uma conta (normalizado: sem espaços, minúsculas,
--    NFKC);
--  * outra conta da mesma pessoa dessas contas, pelo vínculo atual OU pelo vínculo da foto da
--    campanha. Assim, tirar o vínculo e pôr de volta no meio da campanha não abre brecha.
CREATE FUNCTION public.revisao_normalizar_email(p text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT nullif(lower(normalize(btrim(p), NFKC)), '') $$;

CREATE FUNCTION public.revisao_item_conferir_decisao() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    v_estado   text;
    v_email    text;
    v_provedor text;
    v_sujeito  text;
    v_contas   uuid[];
    v_pessoas  uuid[];
    v_pessoa_atual uuid;
  BEGIN
    -- Só o encerramento (função da dona) marca o que ficou pendente como "sem decisão".
    IF NEW.decisao = 'SEM_DECISAO' THEN
      IF OLD.decisao <> 'PENDENTE' OR current_user <> 'governorweb_owner' THEN
        RAISE EXCEPTION '"sem decisão" só no encerramento da revisão' USING ERRCODE = '42501';
      END IF;
      RETURN NEW;
    END IF;
    SELECT r.estado INTO v_estado FROM public.revisao_acesso r WHERE r.id = NEW.revisao_id;
    IF v_estado IS DISTINCT FROM 'ABERTA' THEN
      RAISE EXCEPTION 'revisão encerrada: as decisões são definitivas' USING ERRCODE = '42501';
    END IF;
    IF NEW.decisao NOT IN ('MANTER', 'REVOGAR') THEN
      RAISE EXCEPTION 'decisão inválida' USING ERRCODE = '22023';
    END IF;
    IF NEW.decidida_por IS DISTINCT FROM public.app_operador_atual() THEN
      RAISE EXCEPTION 'decisão só em nome do operador da sessão' USING ERRCODE = '42501';
    END IF;

    SELECT public.revisao_normalizar_email(o.email), o.provedor, o.sujeito_externo INTO v_email, v_provedor, v_sujeito
      FROM public.operador o WHERE o.id = public.app_operador_atual();
    -- Contas do operador no tenant (identidade forte ou e-mail).
    v_contas := ARRAY(
      SELECT c.id FROM public.conta c JOIN public.conector k ON k.organizacao_id = c.organizacao_id AND k.id = c.conector_id
       WHERE c.organizacao_id = NEW.organizacao_id
         AND ( (c.id_externo = v_sujeito AND ((v_provedor = 'ENTRA' AND k.tipo = 'MICROSOFT') OR (v_provedor = 'GOOGLE' AND k.tipo = 'GOOGLE')))
            OR (v_email IS NOT NULL AND (public.revisao_normalizar_email(c.login) = v_email OR public.revisao_normalizar_email(c.email) = v_email)) ));
    -- Pessoas dessas contas: vínculo atual e vínculo da foto desta campanha.
    v_pessoas := ARRAY(
      SELECT c.pessoa_id FROM public.conta c WHERE c.id = ANY (v_contas) AND c.pessoa_id IS NOT NULL
      UNION
      SELECT i.pessoa_id FROM public.revisao_item i WHERE i.revisao_id = NEW.revisao_id AND i.conta_id = ANY (v_contas) AND i.pessoa_id IS NOT NULL);
    SELECT c.pessoa_id INTO v_pessoa_atual FROM public.conta c WHERE c.id = NEW.conta_id;
    IF NEW.conta_id = ANY (v_contas)
       OR NEW.pessoa_id = ANY (v_pessoas)
       OR v_pessoa_atual = ANY (v_pessoas)
       OR (v_email IS NOT NULL AND (public.revisao_normalizar_email(NEW.conta_login) = v_email OR public.revisao_normalizar_email(NEW.conta_email) = v_email))
    THEN
      RAISE EXCEPTION 'ninguém revisa o próprio acesso' USING ERRCODE = '42501';
    END IF;
    NEW.decidida_em := clock_timestamp();
    RETURN NEW;
  END $$;
REVOKE EXECUTE ON FUNCTION public.revisao_normalizar_email(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revisao_normalizar_email(text) TO governorweb_app, governorweb_owner;
REVOKE EXECUTE ON FUNCTION public.revisao_item_conferir_decisao() FROM PUBLIC;
CREATE TRIGGER revisao_item_conferir_decisao BEFORE UPDATE ON public.revisao_item
  FOR EACH ROW EXECUTE FUNCTION public.revisao_item_conferir_decisao();

-- ─── Row-Level Security ──────────────────────────────────────────────────────

ALTER TABLE public.revisao_acesso ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.revisao_acesso FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.revisao_item   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.revisao_item   FORCE  ROW LEVEL SECURITY;

-- Web: todo membro lê (o LEITOR é o auditor); só ADMIN decide, em nome próprio.
CREATE POLICY revisao_acesso_leitura_web ON public.revisao_acesso FOR SELECT TO governorweb_app
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY revisao_item_leitura_web ON public.revisao_item FOR SELECT TO governorweb_app
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY revisao_item_decisao_web ON public.revisao_item FOR UPDATE TO governorweb_app
  USING (organizacao_id = public.app_org_atual() AND public.app_eh_admin())
  WITH CHECK (organizacao_id = public.app_org_atual() AND public.app_eh_admin() AND decidida_por = public.app_operador_atual());

-- Dona: usada por revisao_abrir e revisao_encerrar, na organização do contexto. Conta, role e
-- conector a dona já lê pelas policies de organização existentes (conta_org e afins).
CREATE POLICY revisao_acesso_dona ON public.revisao_acesso FOR ALL TO governorweb_owner
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY revisao_item_dona ON public.revisao_item FOR ALL TO governorweb_owner
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());

-- Vínculo conta → pessoa: a segregação de funções depende dele, e só ADMIN muda pela web (antes,
-- só a rota barrava o LEITOR). Restritiva: soma-se às policies de organização.
CREATE POLICY conta_atualizacao_web_admin ON public.conta AS RESTRICTIVE FOR UPDATE TO governorweb_app
  USING (public.app_eh_admin()) WITH CHECK (public.app_eh_admin());

-- ─── Abrir: campanha e foto das contas, numa operação só ─────────────────────
CREATE FUNCTION public.revisao_abrir(p_nome text, p_escopo text, p_conector uuid, p_prazo timestamptz) RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    v_org  uuid := public.app_org_atual();
    v_op   uuid := public.app_operador_atual();
    v_id   uuid;
    v_conector_nome text;
    v_conector uuid := NULL;
    n integer;
  BEGIN
    IF v_org IS NULL OR v_op IS NULL OR NOT public.app_eh_admin() THEN
      RAISE EXCEPTION 'só ADMIN abre revisão de acesso' USING ERRCODE = '42501';
    END IF;
    IF p_escopo IS NULL OR p_escopo NOT IN ('PRIVILEGIADAS', 'CONVIDADOS', 'CONECTOR', 'INATIVAS_90D') THEN
      RAISE EXCEPTION 'escopo inválido' USING ERRCODE = '22023';
    END IF;
    IF p_prazo IS NULL OR p_prazo <= now() OR p_prazo > now() + interval '180 days' THEN
      RAISE EXCEPTION 'prazo deve ficar entre agora e 180 dias' USING ERRCODE = '22023';
    END IF;
    IF p_escopo = 'CONECTOR' THEN
      SELECT k.id, k.nome INTO v_conector, v_conector_nome FROM public.conector k WHERE k.id = p_conector AND k.organizacao_id = v_org;
      IF v_conector IS NULL THEN
        RAISE EXCEPTION 'conector não encontrado' USING ERRCODE = '22023';
      END IF;
    END IF;

    INSERT INTO public.revisao_acesso (organizacao_id, nome, escopo, conector_id, conector_nome, prazo_em, criada_por)
    VALUES (v_org, btrim(p_nome), p_escopo, v_conector, left(v_conector_nome, 200), p_prazo, v_op)
    RETURNING id INTO v_id;

    INSERT INTO public.revisao_item
      (organizacao_id, revisao_id, conta_id, conector_id, pessoa_id, conector_nome, conta_login, conta_email, conta_nome, tipo_conta, habilitada, mfa_registrado, ultimo_login_em, papeis, papeis_truncados)
    SELECT v_org, v_id, c.id, c.conector_id, c.pessoa_id, left(k.nome, 200),
           left(coalesce(c.login, c.email, c.nome_exibicao, c.id_externo), 320), left(c.email, 320), left(c.nome_exibicao, 300),
           left(c.tipo, 30), c.habilitada, c.mfa_registrado, c.ultimo_login_em,
           coalesce((
             SELECT jsonb_agg(jsonb_build_object('papel', left(p.papel_nome, 200), 'escopo', p.escopo, 'atribuicao', p.atribuicao, 'id', p.papel_id_externo) ORDER BY p.papel_nome)
               FROM (SELECT * FROM public.papel_atribuido p0
                      WHERE p0.organizacao_id = v_org AND p0.conta_id = c.id AND p0.privilegiado
                      ORDER BY p0.papel_nome LIMIT 30) p
           ), '[]'::jsonb),
           (SELECT count(*) > 30 FROM public.papel_atribuido p1 WHERE p1.organizacao_id = v_org AND p1.conta_id = c.id AND p1.privilegiado)
      FROM public.conta c
      JOIN public.conector k ON k.organizacao_id = c.organizacao_id AND k.id = c.conector_id
     WHERE c.organizacao_id = v_org
       AND c.removida_em IS NULL
       AND CASE p_escopo
             WHEN 'PRIVILEGIADAS' THEN EXISTS (SELECT 1 FROM public.papel_atribuido p WHERE p.organizacao_id = v_org AND p.conta_id = c.id AND p.privilegiado)
             WHEN 'CONVIDADOS' THEN c.tipo = 'CONVIDADO'
             WHEN 'CONECTOR' THEN c.conector_id = v_conector
             WHEN 'INATIVAS_90D' THEN c.tipo IN ('USUARIO', 'CONVIDADO') AND c.habilitada IS DISTINCT FROM false
                                      AND coalesce(c.ultimo_login_em, c.criada_na_origem_em, '-infinity'::timestamptz) < now() - interval '90 days'
           END;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 0 THEN
      RAISE EXCEPTION 'nenhuma conta no escopo' USING ERRCODE = '22023';
    END IF;
    IF n > 5000 THEN
      RAISE EXCEPTION 'escopo com mais de 5000 contas: divida por conector' USING ERRCODE = '22023';
    END IF;
    RETURN v_id;
  END $$;

-- ─── Encerrar: decisões definitivas; o pendente vira "sem decisão" ───────────
CREATE FUNCTION public.revisao_encerrar(p_revisao uuid) RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    v_org uuid := public.app_org_atual();
    v_op  uuid := public.app_operador_atual();
    n integer;
  BEGIN
    IF v_org IS NULL OR v_op IS NULL OR NOT public.app_eh_admin() THEN
      RAISE EXCEPTION 'só ADMIN encerra revisão de acesso' USING ERRCODE = '42501';
    END IF;
    PERFORM 1 FROM public.revisao_acesso WHERE id = p_revisao AND organizacao_id = v_org AND estado = 'ABERTA' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'revisão não encontrada ou já encerrada' USING ERRCODE = 'P0002';
    END IF;
    -- Trava os itens antes de encerrar: uma decisão em andamento termina antes, e uma que chegar
    -- depois espera e encontra a campanha encerrada (o trigger relê o estado).
    PERFORM 1 FROM public.revisao_item WHERE organizacao_id = v_org AND revisao_id = p_revisao FOR UPDATE;
    UPDATE public.revisao_acesso SET estado = 'ENCERRADA', encerrada_por = v_op, encerrada_em = clock_timestamp()
     WHERE id = p_revisao AND organizacao_id = v_org;
    UPDATE public.revisao_item SET decisao = 'SEM_DECISAO'
     WHERE organizacao_id = v_org AND revisao_id = p_revisao AND decisao = 'PENDENTE';
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
  END $$;

REVOKE EXECUTE ON FUNCTION public.revisao_abrir(text, text, uuid, timestamptz), public.revisao_encerrar(uuid) FROM PUBLIC;

-- ─── Privilégios ─────────────────────────────────────────────────────────────

GRANT SELECT ON public.revisao_acesso, public.revisao_item TO governorweb_app;
GRANT UPDATE (decisao, justificativa, decidida_por) ON public.revisao_item TO governorweb_app;
GRANT EXECUTE ON FUNCTION public.revisao_abrir(text, text, uuid, timestamptz), public.revisao_encerrar(uuid) TO governorweb_app;

-- Trilha: abrir, decidir e encerrar são ações da web (lista de permissão por role, alpha.9).
DROP POLICY auditoria_insercao_web ON public.registro_auditoria;
CREATE POLICY auditoria_insercao_web ON public.registro_auditoria FOR INSERT TO governorweb_app
  WITH CHECK (
    organizacao_id = public.app_org_atual()
    AND (operador_id IS NULL OR operador_id = public.app_operador_atual())
    AND acao IN (
      'ORGANIZACAO_SELECIONADA',
      'CONECTOR_CRIADO', 'CONECTOR_RECUSADO', 'CONECTOR_AGENDAMENTO_ALTERADO', 'CONECTOR_REMOVIDO',
      'COLETA_SOLICITADA', 'PESSOA_VINCULADA', 'ACESSO_TIMELINE_ALTERADO', 'RETENCAO_ALTERADA',
      'TIMELINE_CONSULTADA', 'EXPORTACAO_GERADA', 'TOKEN_API_CRIADO', 'TOKEN_API_REVOGADO', 'METRICAS_CONSULTADAS',
      'DETECCAO_TRIADA', 'DETECCOES_CONSULTADAS',
      'REVISAO_ABERTA', 'REVISAO_DECIDIDA', 'REVISAO_ENCERRADA'
    )
  );
