import { describe, expect, it, vi } from "vitest";
import { FORMATO_TOKEN, gerarToken, hashDoToken, tokenDoCabecalho } from "./token";
import { CATALOGO, CODIGOS_METRICAS } from "./catalogo";

vi.mock("server-only", () => ({}));
const { jsonCanonico } = await import("./calcular");

describe("tokens de API", () => {
  it("gera token no formato, com prefixo próprio e hash SHA-256 do token inteiro", () => {
    const { token, prefixo, hash } = gerarToken();
    expect(token).toMatch(FORMATO_TOKEN);
    expect(token.startsWith(`${prefixo}_`)).toBe(true);
    expect(prefixo).toMatch(/^gwm_[A-Za-z0-9]{8}$/);
    expect(hash).toEqual(hashDoToken(token));
    expect(hash).toHaveLength(32);
    expect(gerarToken().token).not.toBe(token);
  });

  it("aceita só Bearer com o formato exato", () => {
    const { token } = gerarToken();
    expect(tokenDoCabecalho(`Bearer ${token}`)).toBe(token);
    expect(tokenDoCabecalho(`bearer ${token}`)).toBe(token);
    for (const ruim of [null, "", token, `Basic ${token}`, `Bearer  ${token}`, `Bearer ${token} extra`, `Bearer ${token}x`, "Bearer gwm_curto"]) {
      expect(tokenDoCabecalho(ruim)).toBeNull();
    }
  });
});

describe("catálogo", () => {
  it("códigos únicos e estáveis, com referência e unidade", () => {
    expect(CODIGOS_METRICAS.size).toBe(CATALOGO.length);
    for (const m of CATALOGO) {
      expect(m.codigo).toMatch(/^[a-z]+\.[a-z0-9_]+$/);
      expect(m.referencias.length).toBeGreaterThan(0);
    }
  });

  it("JSON canônico independe da ordem das chaves", () => {
    expect(jsonCanonico({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe(jsonCanonico({ a: { c: null, d: [2, { x: 2, y: 1 }] }, b: 1 }));
    expect(jsonCanonico({ a: undefined, b: 1 })).toBe('{"b":1}');
  });
});

describe("rotas públicas /api/v1", () => {
  it("toda rota em src/app/api/v1 exige token (o proxy libera o prefixo inteiro)", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const raiz = join(process.cwd(), "src/app/api/v1");
    const rotas = (await readdir(raiz, { recursive: true })).filter((f) => f.endsWith("route.ts"));
    expect(rotas.length).toBeGreaterThan(0);
    for (const r of rotas) {
      const codigo = (await readFile(join(raiz, r), "utf8")).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      const handlers = codigo.match(/export (async function|const) (GET|POST|PUT|PATCH|DELETE)\b/g) ?? [];
      const chamadas = codigo.match(/const acesso = await exigirToken\(req\);\s*if \(!acesso\.ok\) return acesso\.resposta;/g) ?? [];
      expect(handlers.length).toBeGreaterThan(0);
      expect(chamadas.length).toBe(handlers.length);
    }
  });
});
