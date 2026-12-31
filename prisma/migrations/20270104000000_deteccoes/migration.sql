-- v0.3.0-alpha.1 — detecções de ameaça de identidade e score de risco (Fase 1c, M12)
--
-- O coletor avalia as regras de detecção sobre os eventos que acabou de coletar, ainda em
-- memória, e grava só o resultado. Ele continua sem leitura da timeline (alpha.9): para correlacionar
-- logins entre duas coletas, guarda apenas o último login com sucesso de cada conta (horário e país).
--
-- Quem lê:
--   * detalhe da detecção (evidência: países, horários, ids de eventos) = dado de atividade da pessoa,
--     com a mesma regra da timeline (ADMIN ou leitor autorizado, LGPD);
--   * contagens por pessoa e severidade, para o score de risco, por função que não devolve evidência.
-- Quem triagem: ADMIN, só as colunas de triagem, em nome próprio e com registro na trilha.

-- ─── Tabelas ─────────────────────────────────────────────────────────────────

CREATE TABLE public.deteccao (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE CASCADE,
  regra           text NOT NULL CHECK (regra ~ '^[A-Z0-9_]{3,60}$'),
  -- Identidade estável da ocorrência (ex.: conector + id do evento que disparou): coletas que se
  -- sobrepõem não duplicam a detecção.
  chave           text NOT NULL CHECK (char_length(chave) BETWEEN 1 AND 300),
  severidade      text NOT NULL CHECK (severidade IN ('BAIXA', 'MEDIA', 'ALTA', 'CRITICA')),
  titulo          text NOT NULL CHECK (char_length(titulo) <= 300),
  conta_id        uuid,
  conector_id     uuid NOT NULL,
  -- Quando aconteceu (evento que disparou), não quando foi detectada.
  ocorrida_em     timestamptz NOT NULL,
  detectada_em    timestamptz NOT NULL DEFAULT now(),
  detalhes        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(detalhes) <= 4096),
  estado          text NOT NULL DEFAULT 'ABERTA' CHECK (estado IN ('ABERTA', 'RECONHECIDA', 'FALSO_POSITIVO')),
  -- Sem ação na exclusão: quem triou tem registro na trilha (FK RESTRICT), então não some.
  triada_por      uuid REFERENCES public.operador (id),
  triada_em       timestamptz,
  nota_triagem    text CHECK (char_length(nota_triagem) <= 500),
  UNIQUE (organizacao_id, regra, chave),
  FOREIGN KEY (organizacao_id, conta_id) REFERENCES public.conta (organizacao_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organizacao_id, conector_id) REFERENCES public.conector (organizacao_id, id) ON DELETE CASCADE
);
CREATE INDEX deteccao_lista_idx ON public.deteccao (organizacao_id, estado, ocorrida_em DESC);
-- Supressão: o coletor procura detecção da mesma regra para a mesma conta perto do horário.
CREATE INDEX deteccao_supressao_idx ON public.deteccao (organizacao_id, regra, conta_id, ocorrida_em);

-- Estado mínimo para correlacionar logins entre coletas (viagem impossível). Só do coletor.
CREATE TABLE public.deteccao_ultimo_login (
  organizacao_id  uuid NOT NULL,
  conta_id        uuid NOT NULL,
  ocorrido_em     timestamptz NOT NULL,
  pais            text NOT NULL CHECK (pais ~ '^[A-Z]{2}$'),
  PRIMARY KEY (organizacao_id, conta_id),
  FOREIGN KEY (organizacao_id, conta_id) REFERENCES public.conta (organizacao_id, id) ON DELETE CASCADE
);

-- Triagem: o banco carimba a data e só aceita a triagem em nome do operador do contexto.
CREATE FUNCTION public.deteccao_carimbar_triagem() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  BEGIN
    IF NEW.triada_por IS DISTINCT FROM public.app_operador_atual() THEN
      RAISE EXCEPTION 'triagem só em nome do operador da sessão' USING ERRCODE = '42501';
    END IF;
    NEW.triada_em := now();
    RETURN NEW;
  END $$;
REVOKE EXECUTE ON FUNCTION public.deteccao_carimbar_triagem() FROM PUBLIC;
CREATE TRIGGER deteccao_carimbar_triagem BEFORE UPDATE OF estado, triada_por, nota_triagem ON public.deteccao
  FOR EACH ROW EXECUTE FUNCTION public.deteccao_carimbar_triagem();

-- ─── Row-Level Security ──────────────────────────────────────────────────────

ALTER TABLE public.deteccao              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deteccao              FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.deteccao_ultimo_login ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deteccao_ultimo_login FORCE  ROW LEVEL SECURITY;

-- Web: lê com a permissão de timeline; triagem só por ADMIN, em nome próprio.
CREATE POLICY deteccao_leitura_web ON public.deteccao FOR SELECT TO governorweb_app
  USING (organizacao_id = public.app_org_atual() AND public.app_pode_ver_timeline());
CREATE POLICY deteccao_triagem_web ON public.deteccao FOR UPDATE TO governorweb_app
  USING (organizacao_id = public.app_org_atual() AND public.app_eh_admin())
  WITH CHECK (organizacao_id = public.app_org_atual() AND public.app_eh_admin() AND triada_por = public.app_operador_atual());

-- Coletor: grava detecções novas (sempre ABERTA) e consulta as recentes da organização para suprimir
-- repetição. 31 dias cobrem a maior janela de coleta (30 dias); o histórico mais antigo não é dele.
CREATE POLICY deteccao_insercao_coletor ON public.deteccao FOR INSERT TO governorweb_coletor
  WITH CHECK (organizacao_id = public.app_org_atual() AND estado = 'ABERTA' AND triada_por IS NULL);
CREATE POLICY deteccao_leitura_coletor ON public.deteccao FOR SELECT TO governorweb_coletor
  USING (organizacao_id = public.app_org_atual() AND ocorrida_em > now() - interval '31 days');
CREATE POLICY deteccao_ultimo_login_coletor ON public.deteccao_ultimo_login FOR ALL TO governorweb_coletor
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());

-- Dona: usada só pelas funções SECURITY DEFINER abaixo (contagens e retenção), na organização do contexto.
CREATE POLICY deteccao_dona_leitura ON public.deteccao FOR SELECT TO governorweb_owner
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY deteccao_dona_retencao ON public.deteccao FOR DELETE TO governorweb_owner
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY deteccao_ultimo_login_dona ON public.deteccao_ultimo_login FOR SELECT TO governorweb_owner
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY deteccao_ultimo_login_dona_retencao ON public.deteccao_ultimo_login FOR DELETE TO governorweb_owner
  USING (organizacao_id = public.app_org_atual());

-- ─── Funções ─────────────────────────────────────────────────────────────────

-- Score de risco: contagem de detecções por pessoa (vínculo atual da conta) e severidade, sem
-- evidência. Falso positivo não conta. Disponível a todo membro, como as constatações de postura.
CREATE FUNCTION public.deteccao_contagem_por_pessoa(p_desde timestamptz)
  RETURNS TABLE (pessoa_id uuid, severidade text, n bigint)
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT c.pessoa_id, d.severidade, count(*)::bigint
      FROM public.deteccao d
      LEFT JOIN public.conta c ON c.organizacao_id = d.organizacao_id AND c.id = d.conta_id
     WHERE d.organizacao_id = public.app_org_atual()
       AND d.estado <> 'FALSO_POSITIVO'
       AND d.ocorrida_em >= p_desde
     GROUP BY c.pessoa_id, d.severidade
  $$;
-- (A conta é lida pela policy conta_org, que vale para todas as roles na organização do contexto.)
REVOKE EXECUTE ON FUNCTION public.deteccao_contagem_por_pessoa(timestamptz) FROM PUBLIC;

-- Métrica da ponte com o GRCWeb: detecções ainda sem triagem, detectadas antes de p_antes
-- (ex.: há mais de 24 horas). Só contagem.
CREATE FUNCTION public.deteccao_contagem_pendente(p_antes timestamptz) RETURNS bigint
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT count(*)::bigint
      FROM public.deteccao d
     WHERE d.organizacao_id = public.app_org_atual()
       AND d.estado = 'ABERTA'
       AND d.detectada_em < p_antes
  $$;
REVOKE EXECUTE ON FUNCTION public.deteccao_contagem_pendente(timestamptz) FROM PUBLIC;

-- Retenção (LGPD): a evidência das detecções e o último login seguem o prazo da timeline.
CREATE OR REPLACE FUNCTION public.evento_aplicar_retencao() RETURNS bigint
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
    DELETE FROM public.deteccao d
     WHERE d.organizacao_id = public.app_org_atual()
       AND d.ocorrida_em < now() - make_interval(days => dias);
    DELETE FROM public.deteccao_ultimo_login u
     WHERE u.organizacao_id = public.app_org_atual()
       AND u.ocorrido_em < now() - make_interval(days => dias);
    RETURN apagados;
  END;
  $$;

-- ─── Privilégios ─────────────────────────────────────────────────────────────

GRANT SELECT ON public.deteccao TO governorweb_app;
GRANT UPDATE (estado, triada_por, nota_triagem) ON public.deteccao TO governorweb_app;
GRANT EXECUTE ON FUNCTION public.deteccao_contagem_por_pessoa(timestamptz), public.deteccao_contagem_pendente(timestamptz) TO governorweb_app;

GRANT SELECT (id, regra, chave, conta_id, ocorrida_em) ON public.deteccao TO governorweb_coletor;
GRANT INSERT (organizacao_id, regra, chave, severidade, titulo, conta_id, conector_id, ocorrida_em, detalhes)
  ON public.deteccao TO governorweb_coletor;
GRANT SELECT, INSERT, UPDATE ON public.deteccao_ultimo_login TO governorweb_coletor;

-- Trilha: a triagem e a consulta da lista de detecções (que mostra país e IP das pessoas, como a
-- timeline) são ações da web (lista de permissão por role, alpha.9).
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
      'DETECCAO_TRIADA', 'DETECCOES_CONSULTADAS'
    )
  );
