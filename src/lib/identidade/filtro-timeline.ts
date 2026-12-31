/**
 * Filtros da timeline (issue #34), compartilhados pela Pessoa 360 e pela exportação.
 *
 * Os parâmetros vêm da URL (texto não confiável): tudo é validado com Zod, com
 * tamanho máximo, e valor inválido vira "sem filtro" em vez de erro. A consulta
 * sempre roda dentro de `comOrganizacao`, então a RLS continua valendo (inclusive a
 * política que exige permissão de timeline).
 */
import { isIP } from "node:net";
import { z } from "zod";

export const FONTES = ["ENTRA_LOGIN", "ENTRA_AUDITORIA", "GOOGLE_LOGIN", "GOOGLE_ADMIN", "DEVOPS_AUDITORIA"] as const;

/** Data no formato AAAA-MM-DD (campo date do navegador). */
const dia = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  // Data real: 2026-02-31 não vira 03/03 em silêncio.
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  })
  .optional()
  .catch(undefined);

const textoCurto = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || undefined)
    .optional()
    .catch(undefined);

export const esquemaFiltroTimeline = z.object({
  fonte: z.enum(FONTES).optional().catch(undefined),
  resultado: z.enum(["SUCESSO", "FALHA"]).optional().catch(undefined),
  /** ator: eventos feitos pelas contas da pessoa; alvo: eventos que atingiram as contas dela. */
  papel: z.enum(["ator", "alvo", "ambos"]).default("ator").catch("ator"),
  ip: z
    .string()
    .trim()
    .refine((v) => isIP(v) !== 0)
    .optional()
    .catch(undefined),
  pais: textoCurto(60),
  aplicativo: textoCurto(100),
  de: dia,
  ate: dia,
  /** Cursor da paginação: `ocorridoEm` ISO e id do último evento da página anterior. */
  antes: z
    .string()
    .max(80)
    .refine((v) => {
      const [quando, id, ...resto] = v.split("|");
      return resto.length === 0 && !Number.isNaN(Date.parse(quando ?? "")) && /^\d{4}-\d{2}-\d{2}T/.test(quando ?? "") && z.guid().safeParse(id).success;
    })
    .optional()
    .catch(undefined),
});

export type FiltroTimeline = z.infer<typeof esquemaFiltroTimeline>;

/** Chaves aceitas na URL; nenhuma outra é lida (sem montar objeto com chaves arbitrárias). */
const CHAVES = ["fonte", "resultado", "papel", "ip", "pais", "aplicativo", "de", "ate", "antes"] as const;

/** Lê os filtros de `searchParams` (objeto da página ou URLSearchParams da rota). */
export function lerFiltroTimeline(origem: URLSearchParams | Record<string, string | string[] | undefined>): FiltroTimeline {
  const ler = (chave: (typeof CHAVES)[number]): string | undefined => {
    if (origem instanceof URLSearchParams) return origem.get(chave) ?? undefined;
    const v = Object.prototype.hasOwnProperty.call(origem, chave) ? Object.getOwnPropertyDescriptor(origem, chave)?.value : undefined;
    const valor: unknown = Array.isArray(v) ? v[0] : v;
    return typeof valor === "string" ? valor : undefined;
  };
  return esquemaFiltroTimeline.parse(Object.fromEntries(CHAVES.map((c) => [c, ler(c)] as const)));
}

/**
 * Monta o `where` do Prisma para os eventos da pessoa.
 * "Sobre a pessoa" casa o alvo da auditoria com o login de cada conta DENTRO do mesmo
 * conector e só quando o alvo é do tipo usuário: um grupo ou app com nome igual ao
 * e-mail dela, ou o mesmo UPN em outro tenant, não entram na timeline dela.
 */
export function whereTimeline(f: FiltroTimeline, contas: { id: string; login: string | null; conectorId: string }[]) {
  const ids = contas.map((c) => c.id);
  const comoAtor = { contaId: { in: ids } };
  const alvos = contas
    .filter((c): c is typeof c & { login: string } => Boolean(c.login))
    .map((c) => ({ conectorId: c.conectorId, alvo: c.login.toLowerCase(), detalhes: { path: ["tipoAlvo"], equals: "User" } }));
  // Sem login, nenhum evento pode ser "sobre a pessoa" (id impossível garante lista vazia).
  const comoAlvo = alvos.length ? { OR: alvos } : { contaId: { in: [] as string[] } };
  const quem = f.papel === "alvo" ? comoAlvo : f.papel === "ambos" ? { OR: [comoAtor, comoAlvo] } : comoAtor;

  const periodo: { gte?: Date; lt?: Date } = {};
  if (f.de) periodo.gte = new Date(`${f.de}T00:00:00Z`);
  if (f.ate) periodo.lt = new Date(new Date(`${f.ate}T00:00:00Z`).getTime() + 86_400_000);

  const filtros: object[] = [quem];
  if (f.fonte) filtros.push({ fonte: f.fonte });
  if (f.resultado) filtros.push({ resultado: f.resultado });
  if (f.ip) filtros.push({ ip: f.ip });
  if (f.pais) filtros.push({ pais: { contains: f.pais, mode: "insensitive" } });
  if (f.aplicativo) filtros.push({ aplicativo: { contains: f.aplicativo, mode: "insensitive" } });
  if (periodo.gte || periodo.lt) filtros.push({ ocorridoEm: periodo });
  if (f.antes) {
    const [quando, id] = f.antes.split("|") as [string, string];
    const t = new Date(quando);
    // Ordem (ocorridoEm desc, id desc): a próxima página começa depois do último visto.
    filtros.push({ OR: [{ ocorridoEm: { lt: t } }, { ocorridoEm: t, id: { lt: id } }] });
  }
  return { AND: filtros };
}

/** Cursor para a próxima página a partir do último evento exibido. */
export function cursorDe(ultimo: { ocorridoEm: Date; id: string }): string {
  return `${ultimo.ocorridoEm.toISOString()}|${ultimo.id}`;
}

/** Filtros ativos em forma de URLSearchParams (sem o cursor), para links e exportação. */
export function paramsDoFiltro(f: FiltroTimeline, extra: Partial<Record<keyof FiltroTimeline, string | undefined>> = {}): URLSearchParams {
  const p = new URLSearchParams();
  const tudo: Record<string, string | undefined> = { ...f, antes: undefined, ...extra };
  for (const [k, v] of Object.entries(tudo)) {
    if (v && !(k === "papel" && v === "ator")) p.set(k, v);
  }
  return p;
}

/** Resumo dos filtros para a trilha de auditoria (quem consultou o quê). */
export function resumoFiltro(f: FiltroTimeline): Record<string, string | null> {
  return {
    fonte: f.fonte ?? null,
    resultado: f.resultado ?? null,
    papel: f.papel,
    ip: f.ip ?? null,
    pais: f.pais ?? null,
    aplicativo: f.aplicativo ?? null,
    de: f.de ?? null,
    ate: f.ate ?? null,
  };
}
