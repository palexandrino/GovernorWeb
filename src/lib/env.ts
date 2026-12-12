/**
 * Leitura centralizada das variáveis de ambiente.
 * Em execução, a aplicação falha ao subir se um segredo estiver ausente ou fraco,
 * em vez de cair num valor padrão conhecido. O build não precisa dos segredos.
 */
import "server-only";

const emBuild = process.env.NEXT_PHASE === "phase-production-build";

function obrigatoria(nome: string, tamanhoMinimo = 1): string {
  // eslint-disable-next-line security/detect-object-injection -- `nome` é sempre uma constante deste arquivo
  const valor = process.env[nome];
  if (!valor || valor.length < tamanhoMinimo) {
    if (emBuild) return "";
    throw new Error(`Variável de ambiente ${nome} ausente ou curta demais (mínimo ${tamanhoMinimo}). Veja o .env.example.`);
  }
  return valor;
}

function opcional(nome: string): string | undefined {
  // eslint-disable-next-line security/detect-object-injection -- `nome` é sempre uma constante deste arquivo
  const valor = process.env[nome];
  return valor && valor.trim() !== "" ? valor : undefined;
}

export function segredoNextAuth(): string {
  return obrigatoria("NEXTAUTH_SECRET", 32);
}

/** Chave de 32 bytes (hex) para cifrar os segredos TOTP. Gere com: openssl rand -hex 32 */
export function chaveTotp(): Buffer {
  const bruta = obrigatoria("TOTP_ENCRYPTION_KEY", 64);
  if (emBuild) return Buffer.alloc(32);
  if (!/^[0-9a-fA-F]{64}$/.test(bruta)) {
    throw new Error("TOTP_ENCRYPTION_KEY precisa ter exatamente 64 caracteres hexadecimais (32 bytes).");
  }
  return Buffer.from(bruta, "hex");
}

export interface ConfigEntra {
  clientId: string;
  clientSecret: string;
  tenantId: string;
}

export function configEntra(): ConfigEntra | undefined {
  const clientId = opcional("ENTRA_CLIENT_ID");
  const clientSecret = opcional("ENTRA_CLIENT_SECRET");
  const tenantId = opcional("ENTRA_TENANT_ID");
  if (!clientId || !clientSecret || !tenantId) return undefined;
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) {
    throw new Error("ENTRA_TENANT_ID precisa ser o GUID do tenant (não use 'common' nem 'organizations').");
  }
  return { clientId, clientSecret, tenantId };
}

export interface ConfigGoogle {
  clientId: string;
  clientSecret: string;
  dominioPermitido: string;
}

export function configGoogle(): ConfigGoogle | undefined {
  const clientId = opcional("GOOGLE_CLIENT_ID");
  const clientSecret = opcional("GOOGLE_CLIENT_SECRET");
  const dominioPermitido = opcional("GOOGLE_ALLOWED_DOMAIN")?.toLowerCase();
  if (!clientId || !clientSecret) return undefined;
  if (!dominioPermitido) {
    throw new Error("GOOGLE_ALLOWED_DOMAIN é obrigatório quando o login com Google está ativo.");
  }
  return { clientId, clientSecret, dominioPermitido };
}
