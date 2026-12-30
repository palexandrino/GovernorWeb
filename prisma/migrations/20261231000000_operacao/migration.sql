-- v0.1.1 — operação do coletor (issues #35 e #37).
--
-- 1. Teste de acesso do conector: uma coleta em modo TESTE só obtém o token e faz uma
--    leitura mínima, sem gravar contas nem eventos. Serve para validar o consentimento.
-- 2. Heartbeat do coletor: cada instância registra que está viva. A tabela é global
--    (metadado operacional, sem dado de organização); a tela mostra só o estado
--    (ativo ou sem sinal), nunca o nome da instância.

ALTER TABLE public.coleta
  ADD COLUMN modo text NOT NULL DEFAULT 'COMPLETA' CHECK (modo IN ('COMPLETA', 'TESTE'));

CREATE TABLE public.coletor_instancia (
  instancia   text PRIMARY KEY CHECK (char_length(instancia) BETWEEN 1 AND 120),
  versao      text NOT NULL DEFAULT '' CHECK (char_length(versao) <= 40),
  iniciado_em timestamptz NOT NULL DEFAULT now(),
  visto_em    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.coletor_instancia ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coletor_instancia FORCE ROW LEVEL SECURITY;

-- A aplicação só lê (estado do coletor no painel); a escrita passa pela função abaixo.
CREATE POLICY coletor_instancia_leitura ON public.coletor_instancia FOR SELECT TO governorweb_app USING (true);
CREATE POLICY coletor_instancia_dona ON public.coletor_instancia FOR ALL TO governorweb_owner USING (true) WITH CHECK (true);

-- Registra o heartbeat e apaga instâncias sem sinal há mais de 7 dias. No máximo 50
-- instâncias: um processo comprometido não enche a tabela com nomes inventados.
CREATE FUNCTION public.coletor_heartbeat(p_instancia text, p_versao text) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  BEGIN
    DELETE FROM public.coletor_instancia WHERE visto_em < now() - interval '7 days';
    IF NOT EXISTS (SELECT 1 FROM public.coletor_instancia WHERE instancia = left(p_instancia, 120))
       AND (SELECT count(*) FROM public.coletor_instancia) >= 50 THEN
      RAISE EXCEPTION 'limite de instâncias do coletor atingido' USING ERRCODE = '54000';
    END IF;
    INSERT INTO public.coletor_instancia (instancia, versao)
    VALUES (left(p_instancia, 120), left(coalesce(p_versao, ''), 40))
    ON CONFLICT (instancia) DO UPDATE SET visto_em = now(), versao = EXCLUDED.versao;
  END;
  $$;

REVOKE EXECUTE ON FUNCTION public.coletor_heartbeat(text, text) FROM PUBLIC;
GRANT SELECT ON public.coletor_instancia TO governorweb_app;
GRANT EXECUTE ON FUNCTION public.coletor_heartbeat(text, text) TO governorweb_app;

-- 3. Busca "sobre a pessoa" na timeline (issue #34): alvo do tipo usuário comparado por
--    igualdade dentro do mesmo conector. Índice parcial para não varrer as partições.
CREATE INDEX evento_alvo_idx ON public.evento (organizacao_id, conector_id, alvo, ocorrido_em DESC) WHERE alvo IS NOT NULL;
