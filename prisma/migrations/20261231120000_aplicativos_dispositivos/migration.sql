-- v0.2.0-alpha.1 — primeiros itens da Fase 1b.
--
-- #18  Aplicativos (registros e service principals) e os METADADOS das credenciais deles:
--      tipo, nome, início e fim. O valor do segredo ou a chave do certificado nunca é lido
--      nem gravado (o coletor só pede os campos de metadados ao Graph).
-- #19  Devices vinculados à pessoa (Entra ID, Intune opcional, Google). Inventário, não MDM.

-- ─── Aplicativos e credenciais ───────────────────────────────────────────────
CREATE TABLE public.aplicativo (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id       uuid NOT NULL,
  conector_id          uuid NOT NULL,
  id_externo           text NOT NULL CHECK (char_length(id_externo) BETWEEN 1 AND 255),
  app_id               text CHECK (app_id IS NULL OR char_length(app_id) <= 100),
  nome                 text NOT NULL CHECK (char_length(nome) <= 300),
  tipo                 text NOT NULL CHECK (tipo IN ('REGISTRO', 'SERVICE_PRINCIPAL')),
  do_proprio_tenant    boolean,
  habilitado           boolean,
  donos                text[] NOT NULL DEFAULT '{}' CHECK (cardinality(donos) <= 50),
  criado_na_origem_em  timestamptz,
  coletado_em          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conector_id, id_externo),
  UNIQUE (organizacao_id, id),
  FOREIGN KEY (organizacao_id, conector_id) REFERENCES public.conector (organizacao_id, id) ON DELETE CASCADE
);
CREATE INDEX aplicativo_org_idx ON public.aplicativo (organizacao_id, nome);

CREATE TABLE public.credencial_aplicativo (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id  uuid NOT NULL,
  aplicativo_id   uuid NOT NULL,
  id_externo      text NOT NULL CHECK (char_length(id_externo) BETWEEN 1 AND 255),
  tipo            text NOT NULL CHECK (tipo IN ('SEGREDO', 'CERTIFICADO')),
  nome            text CHECK (nome IS NULL OR char_length(nome) <= 300),
  inicio          timestamptz,
  fim             timestamptz,
  UNIQUE (aplicativo_id, id_externo),
  FOREIGN KEY (organizacao_id, aplicativo_id) REFERENCES public.aplicativo (organizacao_id, id) ON DELETE CASCADE
);
CREATE INDEX credencial_aplicativo_fim_idx ON public.credencial_aplicativo (organizacao_id, fim);

-- ─── Devices ─────────────────────────────────────────────────────────────────
CREATE TABLE public.dispositivo (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id     uuid NOT NULL,
  conector_id        uuid NOT NULL,
  id_externo         text NOT NULL CHECK (char_length(id_externo) BETWEEN 1 AND 255),
  nome               text CHECK (nome IS NULL OR char_length(nome) <= 300),
  sistema            text CHECK (sistema IS NULL OR char_length(sistema) <= 100),
  versao_sistema     text CHECK (versao_sistema IS NULL OR char_length(versao_sistema) <= 100),
  origem             text NOT NULL CHECK (origem IN ('ENTRA', 'INTUNE', 'GOOGLE_MOVEL', 'GOOGLE_CHROMEOS')),
  vinculo            text CHECK (vinculo IS NULL OR char_length(vinculo) <= 60),
  conformidade       text NOT NULL DEFAULT 'DESCONHECIDA' CHECK (conformidade IN ('CONFORME', 'NAO_CONFORME', 'DESCONHECIDA')),
  gerenciado         boolean,
  criptografado      boolean,
  habilitado         boolean,
  ultimo_contato_em  timestamptz,
  coletado_em        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conector_id, id_externo),
  UNIQUE (organizacao_id, id),
  FOREIGN KEY (organizacao_id, conector_id) REFERENCES public.conector (organizacao_id, id) ON DELETE CASCADE
);

-- Dono ou usuário registrado do device (uma conta da mesma organização).
CREATE TABLE public.dispositivo_conta (
  organizacao_id  uuid NOT NULL,
  dispositivo_id  uuid NOT NULL,
  conta_id        uuid NOT NULL,
  PRIMARY KEY (dispositivo_id, conta_id),
  FOREIGN KEY (organizacao_id, dispositivo_id) REFERENCES public.dispositivo (organizacao_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organizacao_id, conta_id) REFERENCES public.conta (organizacao_id, id) ON DELETE CASCADE
);
CREATE INDEX dispositivo_conta_conta_idx ON public.dispositivo_conta (organizacao_id, conta_id);

-- ─── Row-Level Security ──────────────────────────────────────────────────────
ALTER TABLE public.aplicativo            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.aplicativo            FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.credencial_aplicativo ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credencial_aplicativo FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.dispositivo           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dispositivo           FORCE  ROW LEVEL SECURITY;
ALTER TABLE public.dispositivo_conta     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dispositivo_conta     FORCE  ROW LEVEL SECURITY;

CREATE POLICY aplicativo_org ON public.aplicativo FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY credencial_aplicativo_org ON public.credencial_aplicativo FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY dispositivo_org ON public.dispositivo FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());
CREATE POLICY dispositivo_conta_org ON public.dispositivo_conta FOR ALL
  USING (organizacao_id = public.app_org_atual()) WITH CHECK (organizacao_id = public.app_org_atual());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.aplicativo, public.credencial_aplicativo, public.dispositivo, public.dispositivo_conta TO governorweb_app;
