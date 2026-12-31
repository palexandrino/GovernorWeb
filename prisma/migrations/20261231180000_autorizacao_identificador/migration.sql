-- GovernorWeb — autorização de identificadores externos por organização (issue #42, ameaça T38)
--
-- Problema: com o app multi-tenant compartilhado, o ADMIN de uma organização podia cadastrar o
-- tenant, o domínio Google ou a organização do Azure DevOps de outro cliente da mesma instância
-- e ler os dados dele. Duas barreiras, ambas no banco (a API não consegue contornar):
--
--  1. Um identificador externo pertence a uma organização só (unicidade global).
--  2. Só o operador da plataforma (role dona, fora do painel) autoriza que uma organização
--     cadastre um identificador. Um trigger recusa conector sem autorização, e a coleta
--     confere a autorização a cada execução (revogar interrompe as coletas).

CREATE TABLE public.identificador_autorizado (
  organizacao_id  uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE CASCADE,
  tipo            text NOT NULL CHECK (tipo IN ('MICROSOFT', 'GOOGLE', 'AZURE_DEVOPS', 'AD_ONPREM')),
  identificador   text NOT NULL CHECK (identificador = lower(identificador) AND char_length(identificador) BETWEEN 1 AND 255),
  autorizado_por  text NOT NULL CHECK (char_length(autorizado_por) BETWEEN 1 AND 200),
  motivo          text CHECK (motivo IS NULL OR char_length(motivo) <= 500),
  autorizado_em   timestamptz NOT NULL DEFAULT now(),
  -- Um identificador só pode estar autorizado para uma organização.
  PRIMARY KEY (tipo, identificador)
);
CREATE INDEX identificador_autorizado_org_idx ON public.identificador_autorizado (organizacao_id);

ALTER TABLE public.identificador_autorizado ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.identificador_autorizado FORCE ROW LEVEL SECURITY;

-- A aplicação só LÊ as autorizações da própria organização; quem escreve é a role dona.
CREATE POLICY identificador_autorizado_leitura ON public.identificador_autorizado FOR SELECT TO governorweb_app
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY identificador_autorizado_dona ON public.identificador_autorizado FOR ALL TO governorweb_owner
  USING (true) WITH CHECK (true);
GRANT SELECT ON public.identificador_autorizado TO governorweb_app;

-- Ambientes já existentes: os conectores cadastrados continuam valendo (autorização retroativa).
-- Se o mesmo identificador estiver em duas organizações, a migração falha de propósito: é
-- exatamente o caso que esta mudança proíbe, e precisa de decisão humana.
-- A role dona não tem policy em `conector` (RLS FORCE): sem esta policy temporária, a checagem e o
-- backfill abaixo veriam a tabela vazia. Removida no fim desta mesma migração (que roda como uma
-- transação só: uma falha não deixa nada para trás).
CREATE POLICY conector_migracao_dona_leitura ON public.conector FOR SELECT TO governorweb_owner USING (true);

-- O que precisa ser autorizado: o identificador de cada conector e, no Azure DevOps, também o
-- tenant do Entra usado para pedir o token (ele é tratado como identificador MICROSOFT).
CREATE VIEW public.migracao_autorizacao AS
SELECT DISTINCT organizacao_id, tipo::text AS tipo, lower(identificador_externo) AS identificador
  FROM public.conector
UNION
SELECT DISTINCT organizacao_id, 'MICROSOFT', lower(configuracao->>'tenantId')
  FROM public.conector
 WHERE tipo = 'AZURE_DEVOPS' AND configuracao->>'tenantId' IS NOT NULL;

DO $$
DECLARE dup text; lista text;
BEGIN
  -- Mesmo identificador em mais de uma organização (o próprio T38 já explorado, ou cadastro duplicado
  -- na mesma organização): para com mensagem clara, e um humano decide qual organização fica.
  SELECT string_agg(tipo || ':' || identificador, ', ') INTO dup FROM (
    SELECT tipo, identificador FROM public.migracao_autorizacao GROUP BY 1, 2 HAVING count(*) > 1
    UNION
    SELECT tipo::text, lower(identificador_externo) FROM public.conector GROUP BY 1, 2 HAVING count(*) > 1
  ) d;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'identificadores externos repetidos entre conectores: %. Remova os conectores indevidos antes de migrar (ver T38).', dup;
  END IF;

  -- A autorização retroativa não prova que cada organização é dona do que cadastrou antes desta
  -- versão: o operador precisa revisar esta lista (também em `npm run autorizar -- --listar`).
  SELECT string_agg(organizacao_id || ' ' || tipo || ':' || identificador, '; ' ORDER BY organizacao_id, tipo) INTO lista FROM public.migracao_autorizacao;
  IF lista IS NOT NULL THEN
    RAISE NOTICE 'autorizações criadas a partir dos conectores existentes (revise): %', lista;
  END IF;
END $$;

INSERT INTO public.identificador_autorizado (organizacao_id, tipo, identificador, autorizado_por, motivo)
SELECT organizacao_id, tipo, identificador, 'migração 20261231180000', 'conector existente antes da autorização obrigatória: revisar'
  FROM public.migracao_autorizacao;

-- 1. Unicidade global (índice único vale mesmo com RLS escondendo as outras organizações).
CREATE UNIQUE INDEX conector_identificador_global ON public.conector (tipo, lower(identificador_externo));

-- 2. Conector só com autorização para a própria organização. SECURITY INVOKER: roda com a
--    role da aplicação, que enxerga pelo RLS só as autorizações da organização do contexto.
--    Confere também a configuração que decide QUAL ambiente é lido:
--      - Google: o administrador delegado (sub do token) precisa ser do domínio autorizado;
--      - Azure DevOps: o tenant do token precisa estar autorizado como MICROSOFT para a organização.
CREATE FUNCTION public.conector_exige_autorizacao() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  tenant text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.identificador_autorizado a
     WHERE a.organizacao_id = NEW.organizacao_id
       AND a.tipo = NEW.tipo::text
       AND a.identificador = lower(NEW.identificador_externo)
  ) THEN
    RAISE EXCEPTION 'identificador externo não autorizado para esta organização'
      USING ERRCODE = 'GW403';
  END IF;

  IF NEW.tipo::text = 'GOOGLE'
     AND split_part(lower(coalesce(NEW.configuracao->>'adminDelegado', '')), '@', 2) IS DISTINCT FROM lower(NEW.identificador_externo) THEN
    RAISE EXCEPTION 'administrador delegado fora do domínio autorizado'
      USING ERRCODE = 'GW403';
  END IF;

  IF NEW.tipo::text = 'AZURE_DEVOPS' THEN
    tenant := lower(coalesce(NEW.configuracao->>'tenantId', ''));
    IF tenant !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR NOT EXISTS (
         SELECT 1 FROM public.identificador_autorizado a
          WHERE a.organizacao_id = NEW.organizacao_id AND a.tipo = 'MICROSOFT' AND a.identificador = tenant
       ) THEN
      RAISE EXCEPTION 'tenant do Azure DevOps não autorizado para esta organização'
        USING ERRCODE = 'GW403';
    END IF;
  END IF;

  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.conector_exige_autorizacao() FROM PUBLIC;

CREATE TRIGGER conector_exige_autorizacao
  BEFORE INSERT OR UPDATE OF organizacao_id, tipo, identificador_externo, configuracao ON public.conector
  FOR EACH ROW EXECUTE FUNCTION public.conector_exige_autorizacao();

DROP VIEW public.migracao_autorizacao;
DROP POLICY conector_migracao_dona_leitura ON public.conector;
