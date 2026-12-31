-- GovernorWeb — tokens de API para a ponte com o GRCWeb (Fase 2, M9).
--
-- O GRCWeb (ou outro consumidor) lê as métricas da organização com um token só leitura.
-- O banco guarda só o SHA-256 do token; o valor aparece uma vez, na criação. Só ADMIN cria e
-- revoga, sempre em nome próprio. O token tem validade obrigatória (até 366 dias).

CREATE TABLE public.token_api (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE RESTRICT,
  nome            text NOT NULL CHECK (char_length(nome) BETWEEN 1 AND 80),
  -- Início do token (gwm_ + 8 caracteres), para reconhecer na tela e no log sem expor o segredo.
  prefixo         text NOT NULL UNIQUE CHECK (prefixo ~ '^gwm_[A-Za-z0-9]{8}$'),
  hash            bytea NOT NULL UNIQUE CHECK (octet_length(hash) = 32),
  escopo          text NOT NULL DEFAULT 'metricas:ler' CHECK (escopo IN ('metricas:ler')),
  criado_por      uuid NOT NULL REFERENCES public.operador (id) ON DELETE RESTRICT,
  criado_em       timestamptz NOT NULL DEFAULT now(),
  expira_em       timestamptz NOT NULL,
  revogado_em     timestamptz,
  revogado_por    uuid REFERENCES public.operador (id) ON DELETE RESTRICT,
  ultimo_uso_em   timestamptz,
  CONSTRAINT token_api_validade CHECK (expira_em > criado_em AND expira_em <= criado_em + interval '366 days'),
  CONSTRAINT token_api_revogacao_coerente CHECK ((revogado_em IS NULL) = (revogado_por IS NULL))
);
CREATE INDEX token_api_org_idx ON public.token_api (organizacao_id, criado_em DESC);

ALTER TABLE public.token_api ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.token_api FORCE  ROW LEVEL SECURITY;

-- Só ADMIN da organização ativa vê, cria e revoga.
CREATE POLICY token_api_leitura ON public.token_api FOR SELECT
  USING (organizacao_id = public.app_org_atual() AND public.app_eh_admin());
CREATE POLICY token_api_criacao ON public.token_api FOR INSERT
  WITH CHECK (organizacao_id = public.app_org_atual() AND public.app_eh_admin() AND criado_por = public.app_operador_atual()
              AND revogado_em IS NULL AND ultimo_uso_em IS NULL);
CREATE POLICY token_api_revogacao ON public.token_api FOR UPDATE
  USING (organizacao_id = public.app_org_atual() AND public.app_eh_admin())
  WITH CHECK (organizacao_id = public.app_org_atual() AND public.app_eh_admin());
-- A dona só serve à função de resolução abaixo.
CREATE POLICY token_api_dona ON public.token_api FOR ALL TO governorweb_owner USING (true) WITH CHECK (true);

-- A aplicação nunca lê o hash de volta e só altera as colunas da revogação.
GRANT SELECT (id, organizacao_id, nome, prefixo, escopo, criado_por, criado_em, expira_em, revogado_em, revogado_por, ultimo_uso_em)
  ON public.token_api TO governorweb_app;
GRANT INSERT (organizacao_id, nome, prefixo, hash, escopo, criado_por, expira_em) ON public.token_api TO governorweb_app;
GRANT UPDATE (revogado_em, revogado_por) ON public.token_api TO governorweb_app;

-- Dona da tabela (sem nome fixo de role): as funções SECURITY DEFINER abaixo rodam como ela.
CREATE FUNCTION public.token_api_eh_dona() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT current_user = (SELECT r.rolname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE c.oid = 'public.token_api'::regclass) $$;
REVOKE EXECUTE ON FUNCTION public.token_api_eh_dona() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.token_api_eh_dona() TO governorweb_app;

-- Revogação: definitiva, em nome do próprio ADMIN, e nada mais muda. As funções da dona (último uso
-- e revogação automática quando o criador perde o papel) passam por aqui sem desfazer revogação.
CREATE FUNCTION public.token_api_revogacao_valida() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF OLD.revogado_em IS NOT NULL AND (NEW.revogado_em IS DISTINCT FROM OLD.revogado_em OR NEW.revogado_por IS DISTINCT FROM OLD.revogado_por) THEN
    RAISE EXCEPTION 'token já revogado' USING ERRCODE = 'GW403';
  END IF;
  IF public.token_api_eh_dona() THEN
    RETURN NEW;
  END IF;
  IF OLD.revogado_em IS NOT NULL THEN
    RAISE EXCEPTION 'token já revogado' USING ERRCODE = 'GW403';
  END IF;
  IF NEW.revogado_por IS DISTINCT FROM public.app_operador_atual() OR NEW.revogado_em IS NULL THEN
    RAISE EXCEPTION 'revogação só pelo próprio ADMIN' USING ERRCODE = 'GW403';
  END IF;
  NEW.revogado_em := now();
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.token_api_revogacao_valida() FROM PUBLIC;
CREATE TRIGGER token_api_revogacao_valida
  BEFORE UPDATE ON public.token_api
  FOR EACH ROW EXECUTE FUNCTION public.token_api_revogacao_valida();

-- Quem deixa de ser ADMIN da organização (ou sai dela) leva os tokens junto, de vez: um token
-- vazado não "revive" se a pessoa voltar como ADMIN depois.
CREATE FUNCTION public.token_api_revogar_do_ex_admin() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  t record;
BEGIN
  -- Saiu, perdeu o papel ou a linha de membro foi trocada para outra pessoa ou organização.
  IF TG_OP = 'DELETE' OR NEW.papel IS DISTINCT FROM 'ADMIN'
     OR NEW.operador_id IS DISTINCT FROM OLD.operador_id OR NEW.organizacao_id IS DISTINCT FROM OLD.organizacao_id THEN
    FOR t IN
      UPDATE public.token_api
         SET revogado_em = now(), revogado_por = OLD.operador_id
       WHERE organizacao_id = OLD.organizacao_id AND criado_por = OLD.operador_id AND revogado_em IS NULL
      RETURNING id, prefixo
    LOOP
      -- Na trilha da organização, quando a mudança vem do painel (contexto da organização).
      IF public.app_org_atual() = OLD.organizacao_id THEN
        INSERT INTO public.registro_auditoria (organizacao_id, operador_id, acao, alvo_tipo, alvo_id, detalhes, seq, criado_em, hash_anterior, hash)
        VALUES (OLD.organizacao_id, public.app_operador_atual(), 'TOKEN_API_REVOGADO', 'TOKEN_API', t.id::text,
                jsonb_build_object('prefixo', t.prefixo, 'motivo', 'criador deixou de ser ADMIN'), 0, now(), '\x'::bytea, '\x'::bytea);
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION public.token_api_revogar_do_ex_admin() FROM PUBLIC;
CREATE TRIGGER token_api_revogar_do_ex_admin
  AFTER UPDATE OF papel, operador_id, organizacao_id OR DELETE ON public.membro
  FOR EACH ROW EXECUTE FUNCTION public.token_api_revogar_do_ex_admin();

-- Token apresentado na API → organização. Só devolve token válido (não revogado, não vencido),
-- e o próprio criador continua ADMIN da organização: quem perde o papel leva os tokens junto.
-- Atualiza o último uso no máximo uma vez por minuto (sem escrita a cada requisição).
CREATE FUNCTION public.token_api_resolver(p_hash bytea)
  RETURNS TABLE (token_id uuid, organizacao_id uuid, prefixo text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF p_hash IS NULL OR octet_length(p_hash) <> 32 THEN
    RETURN;
  END IF;
  RETURN QUERY
    UPDATE public.token_api t
       SET ultimo_uso_em = now()
     WHERE t.hash = p_hash
       AND t.revogado_em IS NULL
       AND t.expira_em > now()
       AND EXISTS (SELECT 1 FROM public.membro m
                    WHERE m.organizacao_id = t.organizacao_id AND m.operador_id = t.criado_por AND m.papel = 'ADMIN')
       AND (t.ultimo_uso_em IS NULL OR t.ultimo_uso_em < now() - interval '1 minute')
    RETURNING t.id, t.organizacao_id, t.prefixo;
  IF FOUND THEN
    RETURN;
  END IF;
  -- Usado há menos de um minuto: devolve sem escrever.
  RETURN QUERY
    SELECT t.id, t.organizacao_id, t.prefixo FROM public.token_api t
     WHERE t.hash = p_hash
       AND t.revogado_em IS NULL
       AND t.expira_em > now()
       AND EXISTS (SELECT 1 FROM public.membro m
                    WHERE m.organizacao_id = t.organizacao_id AND m.operador_id = t.criado_por AND m.papel = 'ADMIN');
END $$;
REVOKE EXECUTE ON FUNCTION public.token_api_resolver(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.token_api_resolver(bytea) TO governorweb_app;
