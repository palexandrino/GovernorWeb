/**
 * Configuração de segurança do Google Workspace (M7) pela Cloud Identity Policy API: 2SV, métodos
 * permitidos, confiança no dispositivo, senha, duração da sessão, recuperação de conta, apps menos
 * seguros e apps de terceiros não configurados. Só GET (policies.list), com o escopo
 * cloud-identity.policies.readonly num token próprio.
 *
 * A Policy API devolve as políticas definidas explicitamente (por unidade organizacional ou grupo) e,
 * em alguns casos, as padrão do sistema. Guardamos só os tipos que as regras usam e só valores
 * escalares (nada de pessoa: unidade e grupo são identificadores do Google).
 */
import type { ClienteGoogle } from "./coletor";
import type { ConfiguracaoGoogle, PoliticaGoogle } from "../tipos";

/** Tipos de configuração lidos (sem o prefixo "settings/"). */
export const TIPOS_POLITICA_GOOGLE = new Set([
  "security.two_step_verification_enrollment",
  "security.two_step_verification_enforcement",
  "security.two_step_verification_enforcement_factor",
  "security.two_step_verification_device_trust",
  "security.two_step_verification_grace_period",
  "security.less_secure_apps",
  "security.password",
  "security.session_controls",
  "security.super_admin_account_recovery",
  "security.user_account_recovery",
  "security.advanced_protection_program",
  "api_controls.unconfigured_third_party_apps",
]);

type PoliticaApi = {
  type?: string;
  policyQuery?: { orgUnit?: string; group?: string };
  setting?: { type?: string; value?: Record<string, unknown> };
};

function escalares(valor: Record<string, unknown> | undefined): PoliticaGoogle["valor"] {
  const pares = Object.entries(valor ?? {})
    .slice(0, 30)
    .filter(([k]) => /^[A-Za-z0-9_]{1,60}$/.test(k))
    .map(([k, v]): [string, string | number | boolean | null] | null => {
      if (typeof v === "boolean" || v === null) return [k, v];
      if (typeof v === "number" && Number.isFinite(v)) return [k, v];
      if (typeof v === "string") return [k, v.slice(0, 100)];
      return null;
    })
    .filter((x): x is [string, string | number | boolean | null] => x !== null);
  return Object.fromEntries(pares);
}

export function normalizarPoliticaGoogle(p: PoliticaApi): PoliticaGoogle | null {
  const tipo = (p.setting?.type ?? "").replace(/^settings\//, "");
  if (!TIPOS_POLITICA_GOOGLE.has(tipo)) return null;
  const id = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9/_:.-]{1,120}$/.test(v) ? v : null);
  return { tipo, unidade: id(p.policyQuery?.orgUnit), grupo: id(p.policyQuery?.group), sistema: p.type === "SYSTEM", valor: escalares(p.setting?.value) };
}

export async function coletarConfiguracaoGoogle(cliente: ClienteGoogle): Promise<ConfiguracaoGoogle> {
  const politicas = await cliente.listar<PoliticaApi>("/v1/policies?pageSize=100", "policies", "políticas do Workspace");
  return {
    fonte: "GOOGLE",
    politicas: politicas
      .map(normalizarPoliticaGoogle)
      .filter((x): x is PoliticaGoogle => x !== null)
      .slice(0, 2000),
  };
}
