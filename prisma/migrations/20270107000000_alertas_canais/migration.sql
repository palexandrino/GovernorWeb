-- v0.3.0-alpha.5: integrações de saída (M14). Além do webhook, e-mail, Microsoft Sentinel, syslog
-- (CEF sobre TLS), Jira e ServiceNow. Uma linha da fila por canal, com tentativas próprias: um
-- destino fora do ar não segura os outros. Destinos e credenciais continuam só no ambiente do
-- coletor; o banco guarda só o nome do canal.

ALTER TABLE public.alerta_saida
  ADD COLUMN canal text NOT NULL DEFAULT 'WEBHOOK'
  CHECK (canal IN ('WEBHOOK', 'EMAIL', 'SENTINEL', 'SYSLOG', 'JIRA', 'SERVICENOW'));

-- Os alertas já na fila são do webhook (o único canal até aqui). Daqui em diante o coletor informa.
ALTER TABLE public.alerta_saida ALTER COLUMN canal DROP DEFAULT;

ALTER TABLE public.alerta_saida DROP CONSTRAINT alerta_saida_organizacao_id_origem_referencia_id_key;
ALTER TABLE public.alerta_saida ADD CONSTRAINT alerta_saida_organizacao_id_origem_referencia_id_canal_key
  UNIQUE (organizacao_id, origem, referencia_id, canal);

DROP INDEX public.alerta_saida_pendente_idx;
CREATE INDEX alerta_saida_pendente_idx ON public.alerta_saida (organizacao_id, canal, estado, proxima_tentativa_em);

GRANT INSERT (canal) ON public.alerta_saida TO governorweb_coletor;

-- Só organizações com pendência num canal que este coletor entrega: um canal desligado na
-- configuração deixa as linhas dele paradas (e visíveis na tela), sem acordar o laço a cada minuto.
DROP FUNCTION public.alerta_organizacoes_pendentes();
CREATE FUNCTION public.alerta_organizacoes_pendentes(canais text[]) RETURNS SETOF uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    org record;
    anterior text := current_setting('app.org_id', true);
  BEGIN
    FOR org IN SELECT o.id FROM public.organizacao o LOOP
      PERFORM set_config('app.org_id', org.id::text, true);
      IF EXISTS (
        SELECT 1 FROM public.alerta_saida a
         WHERE a.organizacao_id = org.id AND a.canal = ANY (canais)
           AND a.estado = 'PENDENTE' AND a.proxima_tentativa_em <= now()
      ) THEN
        RETURN NEXT org.id;
      END IF;
    END LOOP;
    PERFORM set_config('app.org_id', coalesce(anterior, ''), true);
  END;
  $$;
REVOKE ALL ON FUNCTION public.alerta_organizacoes_pendentes(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.alerta_organizacoes_pendentes(text[]) TO governorweb_coletor;
