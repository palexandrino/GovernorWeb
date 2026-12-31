-- GovernorWeb — coleta agendada por conector (Fase 1b).
--
-- O ADMIN escolhe um intervalo (1, 6, 12 ou 24 horas) ou deixa a coleta manual. O coletor chama
-- coleta_agendar_vencidas() a cada minuto: a função cria as coletas vencidas na mesma fila das
-- manuais, em nome de quem agendou, e só enquanto essa pessoa continuar ADMIN da organização.

ALTER TABLE public.conector
  ADD COLUMN agendamento_horas integer CHECK (agendamento_horas IN (1, 6, 12, 24)),
  ADD COLUMN agendado_por uuid REFERENCES public.operador (id) ON DELETE RESTRICT,
  ADD COLUMN agendado_em timestamptz,
  ADD CONSTRAINT conector_agendamento_coerente
    CHECK ((agendamento_horas IS NULL AND agendado_por IS NULL AND agendado_em IS NULL)
        OR (agendamento_horas IS NOT NULL AND agendado_por IS NOT NULL AND agendado_em IS NOT NULL));

ALTER TABLE public.coleta
  ADD COLUMN origem text NOT NULL DEFAULT 'MANUAL' CHECK (origem IN ('MANUAL', 'AGENDADA'));

-- A função roda como dona (SECURITY DEFINER) e precisa enxergar os conectores agendados de todas
-- as organizações. A policy só mostra os agendados; membro e coleta já têm policy da dona.
CREATE POLICY conector_dona_agendamento ON public.conector FOR SELECT TO governorweb_owner
  USING (agendamento_horas IS NOT NULL);

CREATE FUNCTION public.coleta_agendar_vencidas() RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  criadas integer;
BEGIN
  INSERT INTO public.coleta (organizacao_id, conector_id, solicitada_por, modo, origem)
  SELECT c.organizacao_id, c.id, c.agendado_por, 'COMPLETA', 'AGENDADA'
    FROM public.conector c
    -- Última coleta completa (manual ou agendada, com sucesso ou não): base do intervalo e da ordem.
    LEFT JOIN LATERAL (
      SELECT max(k.criada_em) AS ultima
        FROM public.coleta k
       WHERE k.organizacao_id = c.organizacao_id AND k.conector_id = c.id AND k.modo = 'COMPLETA'
    ) u ON true
   WHERE c.agendamento_horas IS NOT NULL
     -- Quem agendou perdeu o papel de ADMIN (ou saiu): o agendamento fica suspenso.
     AND EXISTS (
       SELECT 1 FROM public.membro m
        WHERE m.organizacao_id = c.organizacao_id AND m.operador_id = c.agendado_por AND m.papel = 'ADMIN')
     -- Autorização revogada pelo operador da plataforma (T38): não adianta coletar.
     AND EXISTS (
       SELECT 1 FROM public.identificador_autorizado a
        WHERE a.organizacao_id = c.organizacao_id AND a.tipo = c.tipo::text AND a.identificador = lower(c.identificador_externo))
     -- Já há coleta na fila ou em execução: fica de fora (não ocupa vaga do lote).
     AND NOT EXISTS (
       SELECT 1 FROM public.coleta k
        WHERE k.organizacao_id = c.organizacao_id AND k.conector_id = c.id AND k.estado IN ('PENDENTE', 'EXECUTANDO'))
     -- Vencida. Contar as que falharam evita martelar a fonte quando o acesso foi revogado.
     AND (u.ultima IS NULL OR u.ultima <= now() - make_interval(hours => c.agendamento_horas))
   -- Quem está há mais tempo sem coleta vai primeiro: nenhuma organização monopoliza o lote.
   ORDER BY u.ultima NULLS FIRST, c.id
   LIMIT 500
  -- Corrida entre dois coletores: o índice único de coleta ativa barra a duplicata.
  ON CONFLICT (conector_id) WHERE estado IN ('PENDENTE', 'EXECUTANDO') DO NOTHING;
  GET DIAGNOSTICS criadas = ROW_COUNT;
  RETURN criadas;
END $$;
REVOKE EXECUTE ON FUNCTION public.coleta_agendar_vencidas() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.coleta_agendar_vencidas() TO governorweb_app;

-- Só ADMIN agenda, e sempre em nome próprio: nem a aplicação com acesso direto ao banco grava
-- agendado_por de outro operador (a coleta sairia em nome de quem não pediu).
CREATE FUNCTION public.conector_agendamento_proprio() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NEW.agendado_por IS NOT NULL
     AND (NEW.agendado_por IS DISTINCT FROM public.app_operador_atual() OR NOT public.app_eh_admin())
     AND (TG_OP = 'INSERT' OR NEW.agendado_por IS DISTINCT FROM OLD.agendado_por
          OR NEW.agendamento_horas IS DISTINCT FROM OLD.agendamento_horas OR NEW.agendado_em IS DISTINCT FROM OLD.agendado_em) THEN
    RAISE EXCEPTION 'agendamento só pelo próprio ADMIN da organização' USING ERRCODE = 'GW403';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.conector_agendamento_proprio() FROM PUBLIC;
CREATE TRIGGER conector_agendamento_proprio
  BEFORE INSERT OR UPDATE OF agendamento_horas, agendado_por, agendado_em ON public.conector
  FOR EACH ROW EXECUTE FUNCTION public.conector_agendamento_proprio();

-- Histórico de coletas: com agendamento de hora em hora, a tabela cresce 24 linhas por dia por
-- conector. Coletas encerradas há mais de 180 dias saem (o resultado já está na trilha de auditoria).
CREATE FUNCTION public.coleta_aplicar_retencao() RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  apagadas integer;
BEGIN
  DELETE FROM public.coleta
   WHERE estado IN ('CONCLUIDA', 'FALHOU') AND concluida_em < now() - interval '180 days';
  GET DIAGNOSTICS apagadas = ROW_COUNT;
  RETURN apagadas;
END $$;
REVOKE EXECUTE ON FUNCTION public.coleta_aplicar_retencao() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.coleta_aplicar_retencao() TO governorweb_app;
