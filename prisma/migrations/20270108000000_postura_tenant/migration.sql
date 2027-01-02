-- v0.4.0-alpha.1 (M7): retrato da configuração de segurança de cada tenant (Microsoft e Google), lido
-- só com GET e guardado para as regras de postura (SCuBA). Só configuração: nenhum usuário ou grupo é
-- identificado. Um retrato por conector (o mais recente), apagado junto com o conector.

CREATE TABLE public.configuracao_tenant (
  organizacao_id uuid        NOT NULL,
  conector_id    uuid        NOT NULL,
  fonte          text        NOT NULL CHECK (fonte IN ('MICROSOFT', 'GOOGLE')),
  dados          jsonb       NOT NULL CHECK (jsonb_typeof(dados) = 'object' AND octet_length(dados::text) <= 1000000),
  coletada_em    timestamptz NOT NULL,
  CONSTRAINT configuracao_tenant_pkey PRIMARY KEY (organizacao_id, conector_id),
  CONSTRAINT configuracao_tenant_conector_fkey FOREIGN KEY (organizacao_id, conector_id) REFERENCES public.conector (organizacao_id, id) ON DELETE CASCADE
);

ALTER TABLE public.configuracao_tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.configuracao_tenant FORCE  ROW LEVEL SECURITY;

CREATE POLICY configuracao_tenant_org ON public.configuracao_tenant FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());

-- A web só lê (tela de postura); o coletor grava o retrato de cada coleta.
GRANT SELECT ON public.configuracao_tenant TO governorweb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.configuracao_tenant TO governorweb_coletor;
