-- GovernorWeb — âncora externa da cadeia de auditoria (encerra a exceção E1).
--
-- A cadeia de hash detecta alteração feita por quem não tem a role dona. A dona, porém, pode
-- reescrever o log e recalcular os hashes. A defesa é tirar a cabeça da cadeia (seq e hash) do
-- banco com frequência: o coletor lê as cabeças por auditoria_cabecas(), grava cada uma em destinos
-- fora do banco (log da plataforma e Blob imutável) e registra aqui só que exportou.
--
-- A tabela auditoria_ancora NÃO é a âncora: está no mesmo banco e a dona pode mexer nela. Ela só
-- alimenta a tela. A verificação de verdade recalcula a cadeia fora do banco (em Node, sem chamar
-- função do schema da aplicação) e compara com as âncoras guardadas fora (npm run auditoria:verificar).

CREATE TABLE public.auditoria_ancora (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE RESTRICT,
  seq             bigint NOT NULL CHECK (seq > 0),
  hash            bytea NOT NULL CHECK (octet_length(hash) = 32),
  cabeca_em       timestamptz NOT NULL,
  destinos        text[] NOT NULL CHECK (cardinality(destinos) BETWEEN 1 AND 5),
  exportada_em    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auditoria_ancora_org_idx ON public.auditoria_ancora (organizacao_id, exportada_em DESC);

CREATE TRIGGER auditoria_ancora_imutavel
  BEFORE UPDATE OR DELETE ON public.auditoria_ancora
  FOR EACH ROW EXECUTE FUNCTION public.recusar_alteracao_de_log();
CREATE TRIGGER auditoria_ancora_sem_truncate
  BEFORE TRUNCATE ON public.auditoria_ancora
  FOR EACH STATEMENT EXECUTE FUNCTION public.recusar_alteracao_de_log();

ALTER TABLE public.auditoria_ancora ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auditoria_ancora FORCE  ROW LEVEL SECURITY;

-- A aplicação só lê as âncoras da organização ativa. Quem insere é a função abaixo (dona).
CREATE POLICY auditoria_ancora_leitura ON public.auditoria_ancora FOR SELECT
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY auditoria_ancora_dona ON public.auditoria_ancora FOR ALL TO governorweb_owner
  USING (true) WITH CHECK (true);

GRANT SELECT ON public.auditoria_ancora TO governorweb_app;

-- Uma linha por cabeça exportada: repetir a mesma cabeça não cresce a tabela.
CREATE UNIQUE INDEX auditoria_ancora_cabeca_unica ON public.auditoria_ancora (organizacao_id, seq, hash);

-- Cabeça atual da cadeia de cada organização (coletor e verificação).
-- A dona não ganha policy nova em registro_auditoria: a função percorre as organizações e,
-- em cada uma, fixa app.org_id e lê pela mesma policy da aplicação (auditoria_leitura).
-- Devolve só sequência, hash e horário. Nunca o conteúdo do log.
-- O coletor NÃO decide o que exportar por auditoria_ancora (que a dona controla): exporta a
-- cabeça de todas as organizações a cada rodada e confere a continuidade contra a última âncora
-- que ele mesmo gravou fora do banco.
CREATE FUNCTION public.auditoria_cabecas()
  RETURNS TABLE (organizacao_id uuid, seq bigint, hash bytea, cabeca_em timestamptz)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  org uuid;
  org_anterior text := current_setting('app.org_id', true);
  c_seq bigint;
  c_hash bytea;
  c_em timestamptz;
BEGIN
  FOR org IN SELECT o.id FROM public.organizacao o ORDER BY o.id LOOP
    PERFORM set_config('app.org_id', org::text, true);
    c_seq := NULL;
    SELECT r.seq, r.hash, r.criado_em INTO c_seq, c_hash, c_em
      FROM public.registro_auditoria r
     WHERE r.organizacao_id = org
     ORDER BY r.seq DESC
     LIMIT 1;
    CONTINUE WHEN c_seq IS NULL;
    organizacao_id := org; seq := c_seq; hash := c_hash; cabeca_em := c_em;
    RETURN NEXT;
  END LOOP;
  PERFORM set_config('app.org_id', COALESCE(org_anterior, ''), true);
END $$;
REVOKE EXECUTE ON FUNCTION public.auditoria_cabecas() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auditoria_cabecas() TO governorweb_app;

-- Registro da exportação, no contexto da própria organização (o chamador fixa app.org_id).
-- Confere que a cabeça informada existe de fato na cadeia: a aplicação não registra âncora
-- inventada nem de outra organização. Repetir a mesma cabeça não grava de novo.
CREATE FUNCTION public.auditoria_ancora_registrar(p_org uuid, p_seq bigint, p_hash bytea, p_destinos text[])
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  c_em timestamptz;
BEGIN
  IF p_org IS NULL OR p_org IS DISTINCT FROM public.app_org_atual() THEN
    RAISE EXCEPTION 'âncora só da organização ativa' USING ERRCODE = 'GW403';
  END IF;
  IF p_destinos IS NULL OR cardinality(p_destinos) = 0 OR array_position(p_destinos, NULL) IS NOT NULL
     OR EXISTS (SELECT 1 FROM unnest(p_destinos) d WHERE d NOT IN ('log', 'blob', 'arquivo')) THEN
    RAISE EXCEPTION 'destino de âncora inválido' USING ERRCODE = 'check_violation';
  END IF;
  SELECT r.criado_em INTO c_em FROM public.registro_auditoria r
   WHERE r.organizacao_id = p_org AND r.seq = p_seq AND r.hash = p_hash;
  IF c_em IS NULL THEN
    RAISE EXCEPTION 'cabeça de auditoria inexistente' USING ERRCODE = 'GW403';
  END IF;
  INSERT INTO public.auditoria_ancora (organizacao_id, seq, hash, cabeca_em, destinos)
  VALUES (p_org, p_seq, p_hash, c_em, p_destinos)
  ON CONFLICT (organizacao_id, seq, hash) DO NOTHING;
END $$;
REVOKE EXECUTE ON FUNCTION public.auditoria_ancora_registrar(uuid, bigint, bytea, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auditoria_ancora_registrar(uuid, bigint, bytea, text[]) TO governorweb_app;
