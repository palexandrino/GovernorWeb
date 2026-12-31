-- v0.3.0-alpha.2: drift entre coletas (M8) e alertas por webhook (início do M14).
--
-- Drift: a cada coleta, o coletor compara o estado anterior do conector com o novo e grava o que
-- mudou (role privilegiada concedida ou removida, MFA removido, conta reativada, conta criada,
-- credencial nova em aplicativo). A primeira coleta de cada conector é só a linha de base.
-- As mudanças são postura de identidade (como as constatações): qualquer membro da organização vê.
--
-- Alertas: tabela de saída (outbox). O coletor enfileira na mesma transação da coleta e entrega
-- depois do commit, com novas tentativas. A fila não guarda dado pessoal: só a origem, a categoria,
-- a severidade e o id do registro, que a tela mostra com o controle de acesso dela. A URL e a chave
-- do webhook ficam no Key Vault, como configuração da implantação, nunca no banco.

-- ─── Tabelas ─────────────────────────────────────────────────────────────────

CREATE TABLE public.mudanca (
  -- O coletor gera o id (precisa dele para enfileirar o alerta sem ler a tabela de volta).
  id              uuid PRIMARY KEY,
  organizacao_id  uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE CASCADE,
  conector_id     uuid NOT NULL,
  coleta_id       uuid,
  tipo            text NOT NULL CHECK (tipo IN ('PRIVILEGIO_CONCEDIDO', 'PRIVILEGIO_REMOVIDO', 'MFA_REMOVIDO', 'CONTA_REATIVADA', 'CONTA_CRIADA', 'CREDENCIAL_ADICIONADA')),
  severidade      text NOT NULL CHECK (severidade IN ('BAIXA', 'MEDIA', 'ALTA', 'CRITICA')),
  -- Identidade estável da mudança dentro da coleta (tipo + referência): uma coleta repetida não duplica.
  chave           text NOT NULL CHECK (char_length(chave) BETWEEN 1 AND 300),
  titulo          text NOT NULL CHECK (char_length(titulo) <= 300),
  conta_id        uuid,
  aplicativo_id   uuid,
  detalhes        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(detalhes) <= 2048),
  detectada_em    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organizacao_id, chave),
  FOREIGN KEY (organizacao_id, conector_id) REFERENCES public.conector (organizacao_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organizacao_id, conta_id) REFERENCES public.conta (organizacao_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organizacao_id, aplicativo_id) REFERENCES public.aplicativo (organizacao_id, id) ON DELETE CASCADE
);
CREATE INDEX mudanca_lista_idx ON public.mudanca (organizacao_id, detectada_em DESC);
CREATE INDEX mudanca_conta_idx ON public.mudanca (organizacao_id, conta_id, detectada_em DESC);

CREATE TABLE public.alerta_saida (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id        uuid NOT NULL REFERENCES public.organizacao (id) ON DELETE CASCADE,
  origem                text NOT NULL CHECK (origem IN ('DETECCAO', 'MUDANCA')),
  referencia_id         uuid NOT NULL,
  -- Regra da detecção ou tipo da mudança: nunca texto livre.
  categoria             text NOT NULL CHECK (categoria ~ '^[A-Z0-9_]{3,60}$'),
  severidade            text NOT NULL CHECK (severidade IN ('BAIXA', 'MEDIA', 'ALTA', 'CRITICA')),
  criado_em             timestamptz NOT NULL DEFAULT now(),
  estado                text NOT NULL DEFAULT 'PENDENTE' CHECK (estado IN ('PENDENTE', 'ENVIADO', 'FALHOU')),
  tentativas            integer NOT NULL DEFAULT 0 CHECK (tentativas BETWEEN 0 AND 10),
  proxima_tentativa_em  timestamptz NOT NULL DEFAULT now(),
  enviado_em            timestamptz,
  ultimo_erro           text CHECK (char_length(ultimo_erro) <= 300),
  UNIQUE (organizacao_id, origem, referencia_id)
);
CREATE INDEX alerta_saida_pendente_idx ON public.alerta_saida (organizacao_id, estado, proxima_tentativa_em);

-- ─── Row-Level Security ──────────────────────────────────────────────────────

ALTER TABLE public.mudanca      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mudanca      FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.alerta_saida ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alerta_saida FORCE  ROW LEVEL SECURITY;

-- Mudanças: qualquer membro da organização lê (postura, como as constatações); só o coletor grava.
CREATE POLICY mudanca_leitura_web ON public.mudanca FOR SELECT TO governorweb_app
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY mudanca_insercao_coletor ON public.mudanca FOR INSERT TO governorweb_coletor
  WITH CHECK (organizacao_id = public.app_org_atual());
-- Dona: só a retenção (função SECURITY DEFINER). O DELETE com WHERE também passa pela policy de SELECT.
CREATE POLICY mudanca_dona_leitura ON public.mudanca FOR SELECT TO governorweb_owner
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY mudanca_dona_retencao ON public.mudanca FOR DELETE TO governorweb_owner
  USING (organizacao_id = public.app_org_atual());

-- Fila de alertas: o coletor enfileira, lê e atualiza o estado da entrega; a web só lê o estado.
CREATE POLICY alerta_saida_leitura_web ON public.alerta_saida FOR SELECT TO governorweb_app
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY alerta_saida_coletor ON public.alerta_saida FOR ALL TO governorweb_coletor
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY alerta_saida_dona_leitura ON public.alerta_saida FOR SELECT TO governorweb_owner
  USING (organizacao_id = public.app_org_atual());
CREATE POLICY alerta_saida_dona_retencao ON public.alerta_saida FOR DELETE TO governorweb_owner
  USING (organizacao_id = public.app_org_atual());

-- ─── Retenção ────────────────────────────────────────────────────────────────
-- Mudanças seguem o prazo da timeline (falam de pessoas). A fila de alertas guarda 90 dias.

CREATE OR REPLACE FUNCTION public.evento_aplicar_retencao() RETURNS bigint
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    dias integer;
    apagados bigint;
  BEGIN
    DELETE FROM public.alerta_saida a
     WHERE a.organizacao_id = public.app_org_atual()
       AND a.criado_em < now() - interval '90 days';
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
    DELETE FROM public.mudanca m
     WHERE m.organizacao_id = public.app_org_atual()
       AND m.detectada_em < now() - make_interval(days => dias);
    RETURN apagados;
  END;
  $$;

-- ─── Entrega de alertas fora da coleta ───────────────────────────────────────
-- O coletor entrega a cada minuto, sem depender de coleta. Esta função só diz quais organizações têm
-- alerta pendente vencido (ids, nada do conteúdo); a entrega em si roda no contexto de cada uma,
-- pela RLS. Fixa o contexto de cada organização só durante a própria consulta e restaura o anterior.
CREATE FUNCTION public.alerta_organizacoes_pendentes() RETURNS SETOF uuid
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
         WHERE a.organizacao_id = org.id AND a.estado = 'PENDENTE' AND a.proxima_tentativa_em <= now()
      ) THEN
        RETURN NEXT org.id;
      END IF;
    END LOOP;
    PERFORM set_config('app.org_id', coalesce(anterior, ''), true);
  END;
  $$;
REVOKE ALL ON FUNCTION public.alerta_organizacoes_pendentes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.alerta_organizacoes_pendentes() TO governorweb_coletor;

-- ─── Privilégios ─────────────────────────────────────────────────────────────

GRANT SELECT ON public.mudanca TO governorweb_app;
GRANT SELECT ON public.alerta_saida TO governorweb_app;

GRANT INSERT (id, organizacao_id, conector_id, coleta_id, tipo, severidade, chave, titulo, conta_id, aplicativo_id, detalhes)
  ON public.mudanca TO governorweb_coletor;
GRANT SELECT ON public.alerta_saida TO governorweb_coletor;
GRANT INSERT (organizacao_id, origem, referencia_id, categoria, severidade) ON public.alerta_saida TO governorweb_coletor;
GRANT UPDATE (estado, tentativas, proxima_tentativa_em, enviado_em, ultimo_erro) ON public.alerta_saida TO governorweb_coletor;
