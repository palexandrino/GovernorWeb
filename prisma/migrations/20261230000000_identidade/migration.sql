-- GovernorWeb — Fase 1a: Identity 360, timeline, postura de identidade e fila de coleta
--
-- Mesmos princípios da fundação: RLS com FORCE em toda tabela com dado de organização,
-- chaves estrangeiras compostas (organizacao_id, id) para um filho nunca apontar para
-- outra organização, funções com search_path fixo e privilégios concedidos um a um.

-- ─── Ajustes em tabelas existentes ───────────────────────────────────────────

-- Retenção da timeline (LGPD): eventos mais antigos são apagados pela rotina de retenção.
ALTER TABLE public.organizacao
  ADD COLUMN retencao_eventos_dias integer NOT NULL DEFAULT 180 CHECK (retencao_eventos_dias BETWEEN 7 AND 3650);

-- Acesso à timeline: ADMIN sempre; LEITOR só com esta permissão explícita.
ALTER TABLE public.membro ADD COLUMN acesso_timeline boolean NOT NULL DEFAULT false;

-- Configuração NÃO secreta do conector (ex.: e-mail do admin delegado no Google).
-- Segredo nunca entra aqui: as credenciais da plataforma ficam no Key Vault/variáveis de ambiente.
ALTER TABLE public.conector
  ADD COLUMN configuracao jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(configuracao) <= 2048),
  ADD COLUMN ultimo_erro text CHECK (char_length(ultimo_erro) <= 500);

ALTER TABLE public.conta
  ADD COLUMN email text CHECK (email IS NULL OR (email = lower(email) AND char_length(email) <= 320)),
  ADD COLUMN matricula text CHECK (char_length(matricula) <= 100),
  ADD COLUMN departamento text CHECK (char_length(departamento) <= 200),
  ADD COLUMN cargo text CHECK (char_length(cargo) <= 200),
  ADD COLUMN criada_na_origem_em timestamptz,
  ADD COLUMN mfa_registrado boolean,
  ADD COLUMN mfa_resistente_phishing boolean,
  ADD COLUMN mfa_metodos text[] NOT NULL DEFAULT '{}' CHECK (cardinality(mfa_metodos) <= 20),
  -- Vínculo feito à mão por um ADMIN: a unificação automática não sobrescreve.
  ADD COLUMN pessoa_fixada boolean NOT NULL DEFAULT false,
  -- A conta sumiu da fonte na última coleta completa (apagada ou fora do escopo).
  ADD COLUMN removida_em timestamptz,
  ADD CONSTRAINT conta_org_id_unico UNIQUE (organizacao_id, id),
  ADD CONSTRAINT conta_dados_tamanho CHECK (pg_column_size(dados) <= 8192);
CREATE INDEX conta_email_idx ON public.conta (organizacao_id, email);

ALTER TABLE public.pessoa ADD CONSTRAINT pessoa_matricula_tamanho CHECK (char_length(matricula) <= 100);

-- ─── Grupos e associações ────────────────────────────────────────────────────

CREATE TABLE public.grupo (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL,
  conector_id     uuid NOT NULL,
  id_externo      text NOT NULL CHECK (char_length(id_externo) BETWEEN 1 AND 255),
  nome            text NOT NULL CHECK (char_length(nome) <= 300),
  email           text CHECK (email IS NULL OR char_length(email) <= 320),
  tipo            text NOT NULL CHECK (tipo IN ('SEGURANCA', 'MICROSOFT_365', 'DISTRIBUICAO', 'GOOGLE', 'OUTRO')),
  dados           jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(dados) <= 4096),
  coletado_em     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conector_id, id_externo),
  UNIQUE (organizacao_id, id),
  FOREIGN KEY (organizacao_id, conector_id) REFERENCES public.conector (organizacao_id, id) ON DELETE CASCADE
);

CREATE TABLE public.conta_grupo (
  organizacao_id  uuid NOT NULL,
  conta_id        uuid NOT NULL,
  grupo_id        uuid NOT NULL,
  PRIMARY KEY (conta_id, grupo_id),
  FOREIGN KEY (organizacao_id, conta_id) REFERENCES public.conta (organizacao_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organizacao_id, grupo_id) REFERENCES public.grupo (organizacao_id, id) ON DELETE CASCADE
);
CREATE INDEX conta_grupo_grupo_idx ON public.conta_grupo (organizacao_id, grupo_id);

-- ─── Roles administrativas (Entra, Google) ───────────────────────────────────

CREATE TABLE public.papel_atribuido (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id    uuid NOT NULL,
  conta_id          uuid NOT NULL,
  papel_id_externo  text NOT NULL CHECK (char_length(papel_id_externo) BETWEEN 1 AND 255),
  papel_nome        text NOT NULL CHECK (char_length(papel_nome) <= 300),
  escopo            text NOT NULL DEFAULT '/' CHECK (char_length(escopo) <= 500),
  -- ATIVA: em vigor agora. ELEGIVEL: pode ser ativada sob demanda (PIM).
  atribuicao        text NOT NULL CHECK (atribuicao IN ('ATIVA', 'ELEGIVEL')),
  privilegiado      boolean NOT NULL DEFAULT false,
  termina_em        timestamptz,
  coletado_em       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conta_id, papel_id_externo, escopo, atribuicao),
  FOREIGN KEY (organizacao_id, conta_id) REFERENCES public.conta (organizacao_id, id) ON DELETE CASCADE
);
CREATE INDEX papel_atribuido_org_idx ON public.papel_atribuido (organizacao_id, privilegiado);

-- ─── Licenças ────────────────────────────────────────────────────────────────

CREATE TABLE public.licenca (
  organizacao_id  uuid NOT NULL,
  conta_id        uuid NOT NULL,
  sku_id          text NOT NULL CHECK (char_length(sku_id) BETWEEN 1 AND 100),
  sku_nome        text NOT NULL CHECK (char_length(sku_nome) <= 200),
  PRIMARY KEY (conta_id, sku_id),
  FOREIGN KEY (organizacao_id, conta_id) REFERENCES public.conta (organizacao_id, id) ON DELETE CASCADE
);

-- ─── Timeline de atividade (OCSF) ────────────────────────────────────────────
--
-- Tabela particionada por mês. As partições pertencem à role dona; a aplicação só
-- enxerga a tabela-mãe (onde valem a RLS e os privilégios) e pede partições novas
-- pela função evento_garantir_particao, que valida a entrada.

CREATE TABLE public.evento (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE CASCADE,
  conector_id     uuid NOT NULL,
  conta_id        uuid,
  id_externo      text NOT NULL CHECK (char_length(id_externo) BETWEEN 1 AND 255),
  ocorrido_em     timestamptz NOT NULL,
  -- OCSF: 3001 Account Change, 3002 Authentication, 3005 User Access Management, 6003 API Activity
  classe_uid      integer NOT NULL CHECK (classe_uid IN (3001, 3002, 3005, 6003)),
  atividade       text NOT NULL CHECK (char_length(atividade) <= 200),
  resultado       text NOT NULL CHECK (resultado IN ('SUCESSO', 'FALHA', 'DESCONHECIDO')),
  ator_login      text CHECK (char_length(ator_login) <= 320),
  alvo            text CHECK (char_length(alvo) <= 500),
  ip              inet,
  pais            text CHECK (char_length(pais) <= 2),
  cidade          text CHECK (char_length(cidade) <= 200),
  aplicativo      text CHECK (char_length(aplicativo) <= 300),
  fonte           text NOT NULL CHECK (fonte IN ('ENTRA_LOGIN', 'ENTRA_AUDITORIA', 'GOOGLE_LOGIN', 'GOOGLE_ADMIN')),
  -- Subconjunto normalizado do evento bruto. Nunca token ou segredo.
  detalhes        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(detalhes) <= 8192),
  coletado_em     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, ocorrido_em),
  -- Reprocessar a mesma janela não duplica eventos.
  UNIQUE (conector_id, id_externo, ocorrido_em)
) PARTITION BY RANGE (ocorrido_em);

CREATE INDEX evento_tempo_brin ON public.evento USING brin (ocorrido_em);
CREATE INDEX evento_conta_idx ON public.evento (organizacao_id, conta_id, ocorrido_em DESC);
CREATE INDEX evento_ator_idx ON public.evento (organizacao_id, ator_login, ocorrido_em DESC);

-- Partição padrão: eventos com data fora das partições mensais não se perdem.
CREATE TABLE public.evento_padrao PARTITION OF public.evento DEFAULT;

-- Cria (se faltar) a partição do mês que contém p_data. Só aceita datas plausíveis.
CREATE FUNCTION public.evento_garantir_particao(p_data timestamptz) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    inicio date;
    fim date;
    nome text;
  BEGIN
    IF p_data IS NULL OR p_data < now() - interval '10 years' OR p_data > now() + interval '1 year' THEN
      RAISE EXCEPTION 'data fora da faixa aceita para partição' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    inicio := date_trunc('month', p_data AT TIME ZONE 'UTC')::date;
    fim := (inicio + interval '1 month')::date;
    nome := format('evento_%s', to_char(inicio, 'YYYY_MM'));
    IF to_regclass('public.' || nome) IS NOT NULL THEN
      RETURN;
    END IF;
    -- Serializa a criação para duas coletas simultâneas não disputarem a mesma partição.
    PERFORM pg_advisory_xact_lock(hashtextextended('particao:' || nome, 0));
    IF to_regclass('public.' || nome) IS NOT NULL THEN
      RETURN;
    END IF;
    -- Linhas do mês que caíram na partição padrão são movidas para a nova.
    EXECUTE format('CREATE TABLE public.%I (LIKE public.evento INCLUDING DEFAULTS INCLUDING CONSTRAINTS)', nome);
    EXECUTE format(
      'WITH movidas AS (DELETE FROM public.evento_padrao WHERE ocorrido_em >= %L AND ocorrido_em < %L RETURNING *) INSERT INTO public.%I SELECT * FROM movidas',
      inicio, fim, nome);
    EXECUTE format('ALTER TABLE public.evento ATTACH PARTITION public.%I FOR VALUES FROM (%L) TO (%L)', nome, inicio, fim);
  END;
  $$;

-- ─── Fila e histórico de coletas ─────────────────────────────────────────────

CREATE TABLE public.coleta (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL,
  conector_id     uuid NOT NULL,
  solicitada_por  uuid NOT NULL REFERENCES public.operador (id) ON DELETE RESTRICT,
  estado          text NOT NULL DEFAULT 'PENDENTE' CHECK (estado IN ('PENDENTE', 'EXECUTANDO', 'CONCLUIDA', 'FALHOU')),
  criada_em       timestamptz NOT NULL DEFAULT now(),
  iniciada_em     timestamptz,
  concluida_em    timestamptz,
  tentativas      integer NOT NULL DEFAULT 0,
  -- Contagens e duração. Sem dado pessoal.
  resumo          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(resumo) <= 4096),
  -- Mensagem já sanitizada pela aplicação (sem token, sem corpo de resposta).
  erro            text CHECK (char_length(erro) <= 500),
  FOREIGN KEY (organizacao_id, conector_id) REFERENCES public.conector (organizacao_id, id) ON DELETE CASCADE
);
-- No máximo uma coleta pendente ou em execução por conector.
CREATE UNIQUE INDEX coleta_uma_ativa_por_conector ON public.coleta (conector_id) WHERE estado IN ('PENDENTE', 'EXECUTANDO');
CREATE INDEX coleta_fila_idx ON public.coleta (criada_em) WHERE estado = 'PENDENTE';
CREATE INDEX coleta_conector_idx ON public.coleta (organizacao_id, conector_id, criada_em DESC);

-- O coletor pega a próxima coleta de qualquer organização. Devolve só identificadores:
-- os dados são lidos depois, dentro do contexto da organização (RLS).
-- Coletas presas em EXECUTANDO há mais de 30 minutos voltam para a fila (até 3 tentativas).
-- O coletor confere a tentativa ao encerrar: se a coleta voltou para a fila e foi pega
-- por outro processo, o primeiro não grava por cima (ver executar.ts).
CREATE FUNCTION public.coleta_reivindicar(OUT coleta_id uuid, OUT organizacao_id uuid, OUT conector_id uuid, OUT operador_id uuid, OUT tentativa integer)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  BEGIN
    UPDATE public.coleta c
       SET estado = CASE WHEN c.tentativas >= 3 THEN 'FALHOU' ELSE 'PENDENTE' END,
           erro = CASE WHEN c.tentativas >= 3 THEN 'coleta interrompida (tempo esgotado)' ELSE c.erro END,
           concluida_em = CASE WHEN c.tentativas >= 3 THEN now() ELSE NULL END
     WHERE c.estado = 'EXECUTANDO' AND c.iniciada_em < now() - interval '30 minutes';

    UPDATE public.coleta c
       SET estado = 'EXECUTANDO', iniciada_em = now(), tentativas = c.tentativas + 1
     WHERE c.id = (
       SELECT p.id FROM public.coleta p
        WHERE p.estado = 'PENDENTE'
        ORDER BY p.criada_em
        LIMIT 1
        FOR UPDATE SKIP LOCKED)
    RETURNING c.id, c.organizacao_id, c.conector_id, c.solicitada_por, c.tentativas
      INTO coleta_id, organizacao_id, conector_id, operador_id, tentativa;
  END;
  $$;

-- ─── Postura de identidade (constatações) ────────────────────────────────────

CREATE TABLE public.constatacao (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id   uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE CASCADE,
  regra            text NOT NULL CHECK (regra ~ '^[A-Z0-9_]{3,60}$'),
  -- Identifica o sujeito da constatação (conta, pessoa ou conector) para não duplicar.
  chave            text NOT NULL CHECK (char_length(chave) BETWEEN 1 AND 300),
  severidade       text NOT NULL CHECK (severidade IN ('BAIXA', 'MEDIA', 'ALTA', 'CRITICA')),
  titulo           text NOT NULL CHECK (char_length(titulo) <= 300),
  pessoa_id        uuid,
  conta_id         uuid,
  conector_id      uuid,
  detalhes         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(detalhes) <= 4096),
  primeira_vez_em  timestamptz NOT NULL DEFAULT now(),
  ultima_vez_em    timestamptz NOT NULL DEFAULT now(),
  resolvida_em     timestamptz,
  UNIQUE (organizacao_id, regra, chave),
  FOREIGN KEY (organizacao_id, pessoa_id) REFERENCES public.pessoa (organizacao_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organizacao_id, conta_id) REFERENCES public.conta (organizacao_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organizacao_id, conector_id) REFERENCES public.conector (organizacao_id, id) ON DELETE CASCADE
);
CREATE INDEX constatacao_aberta_idx ON public.constatacao (organizacao_id, severidade) WHERE resolvida_em IS NULL;

-- ─── Funções de acesso ───────────────────────────────────────────────────────

-- Verdadeiro se o operador atual pode ler a timeline da organização ativa.
CREATE FUNCTION public.app_pode_ver_timeline() RETURNS boolean
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.membro m
       WHERE m.organizacao_id = public.app_org_atual()
         AND m.operador_id = public.app_operador_atual()
         AND (m.papel = 'ADMIN' OR m.acesso_timeline)
    )
  $$;

-- Retenção (LGPD): apaga eventos da organização ativa mais antigos que o prazo configurado.
-- Roda como dona e não depende de quem pediu a coleta: a política evento_dona_leitura
-- deixa a dona enxergar (para apagar) só os eventos da organização do contexto.
CREATE FUNCTION public.evento_aplicar_retencao() RETURNS bigint
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    dias integer;
    apagados bigint;
  BEGIN
    SELECT o.retencao_eventos_dias INTO dias FROM public.organizacao o WHERE o.id = public.app_org_atual();
    IF dias IS NULL THEN
      RETURN 0;
    END IF;
    DELETE FROM public.evento e
     WHERE e.organizacao_id = public.app_org_atual()
       AND e.ocorrido_em < now() - make_interval(days => dias);
    GET DIAGNOSTICS apagados = ROW_COUNT;
    RETURN apagados;
  END;
  $$;

-- Retenção agendada pelo coletor para TODAS as organizações (inclusive as que não coletam
-- mais). Fixa o contexto de cada organização só durante o próprio DELETE e restaura o anterior.
CREATE FUNCTION public.evento_aplicar_retencao_todas() RETURNS bigint
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    org record;
    anterior text := current_setting('app.org_id', true);
    total bigint := 0;
  BEGIN
    FOR org IN SELECT o.id FROM public.organizacao o LOOP
      PERFORM set_config('app.org_id', org.id::text, true);
      total := total + public.evento_aplicar_retencao();
    END LOOP;
    PERFORM set_config('app.org_id', coalesce(anterior, ''), true);
    RETURN total;
  END;
  $$;

-- Remoção de conector: apaga os eventos dele (tabela particionada, sem FK). Só ADMIN.
CREATE FUNCTION public.evento_apagar_do_conector(p_conector uuid) RETURNS bigint
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    apagados bigint;
  BEGIN
    IF public.app_org_atual() IS NULL OR NOT public.app_eh_admin() THEN
      RAISE EXCEPTION 'somente ADMIN da organização remove eventos de um conector' USING ERRCODE = '42501';
    END IF;
    DELETE FROM public.evento e
     WHERE e.organizacao_id = public.app_org_atual()
       AND e.conector_id = p_conector;
    GET DIAGNOSTICS apagados = ROW_COUNT;
    RETURN apagados;
  END;
  $$;

-- Postura: contagem de logins por autenticação legada por conta, sem expor os eventos.
-- Não depende da permissão de timeline de quem pediu a coleta (devolve só contagens).
CREATE FUNCTION public.evento_contar_logins_legados(p_clientes text[], p_desde timestamptz)
  RETURNS TABLE (conta_id uuid, n bigint)
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT e.conta_id, count(*)::bigint
      FROM public.evento e
     WHERE e.organizacao_id = public.app_org_atual()
       AND e.conta_id IS NOT NULL
       AND e.fonte = 'ENTRA_LOGIN'
       AND e.resultado = 'SUCESSO'
       AND e.ocorrido_em >= p_desde
       AND e.detalhes->>'clienteUsado' = ANY (p_clientes)
     GROUP BY e.conta_id
  $$;

-- ─── Row-Level Security ──────────────────────────────────────────────────────

ALTER TABLE public.grupo           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grupo           FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.conta_grupo     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conta_grupo     FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.papel_atribuido ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.papel_atribuido FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.licenca         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.licenca         FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.evento          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evento          FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.coleta          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coleta          FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.constatacao     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.constatacao     FORCE  ROW LEVEL SECURITY;

CREATE POLICY grupo_org ON public.grupo FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY conta_grupo_org ON public.conta_grupo FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY papel_atribuido_org ON public.papel_atribuido FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY licenca_org ON public.licenca FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY coleta_org ON public.coleta FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY constatacao_org ON public.constatacao FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());

-- Timeline: o coletor grava (inserção e atualização na própria organização), mas a LEITURA
-- exige a permissão de timeline. Assim um LEITOR comum não vê a atividade das pessoas.
CREATE POLICY evento_insercao ON public.evento FOR INSERT
  WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY evento_leitura ON public.evento FOR SELECT
  USING (organizacao_id = public.app_org_atual() AND public.app_pode_ver_timeline());

-- Políticas da role dona, usadas só pelas funções SECURITY DEFINER desta migração:
--  * coleta: coleta_reivindicar precisa enxergar a fila de todas as organizações
--    (devolve apenas identificadores; os dados são lidos depois, com contexto);
--  * evento: retenção, remoção de conector e contagens de postura leem e apagam
--    eventos, mas só da organização do contexto (DELETE com WHERE também passa pela
--    política de SELECT, por isso a dona tem as duas).
CREATE POLICY coleta_dona ON public.coleta FOR ALL TO governorweb_owner USING (true) WITH CHECK (true);
CREATE POLICY evento_dona_leitura ON public.evento FOR SELECT TO governorweb_owner
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY evento_dona_retencao ON public.evento FOR DELETE TO governorweb_owner
  USING (organizacao_id = public.app_org_atual());

-- ─── Privilégios da aplicação ────────────────────────────────────────────────

GRANT SELECT, INSERT, UPDATE, DELETE ON public.grupo, public.conta_grupo, public.papel_atribuido, public.licenca TO governorweb_app;
GRANT SELECT, INSERT, UPDATE ON public.coleta, public.constatacao TO governorweb_app;
GRANT SELECT, INSERT ON public.evento TO governorweb_app;
-- Retenção e acesso à timeline são alterados só por ADMIN (conferido na aplicação e na política de membro).
GRANT UPDATE (retencao_eventos_dias) ON public.organizacao TO governorweb_app;

-- Organização: só ADMIN da organização ativa altera a retenção.
CREATE POLICY organizacao_atualizacao_admin ON public.organizacao FOR UPDATE
  USING (id = public.app_org_atual() AND public.app_eh_admin())
  WITH CHECK (id = public.app_org_atual() AND public.app_eh_admin());

-- Funções novas nascem executáveis por PUBLIC: retira e concede só à aplicação.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  public.evento_garantir_particao(timestamptz),
  public.coleta_reivindicar(),
  public.app_pode_ver_timeline(),
  public.evento_aplicar_retencao(),
  public.evento_aplicar_retencao_todas(),
  public.evento_apagar_do_conector(uuid),
  public.evento_contar_logins_legados(text[], timestamptz)
TO governorweb_app;
