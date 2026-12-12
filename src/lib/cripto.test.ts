import { describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

vi.mock("server-only", () => ({}));
const { cifrar, decifrar } = await import("./cripto");

const chave = randomBytes(32);

describe("AES-256-GCM com contexto", () => {
  it("cifra e decifra com o mesmo contexto", () => {
    expect(decifrar(cifrar("segredo", chave, "totp:a"), chave, "totp:a")).toBe("segredo");
  });

  it("recusa contexto diferente (valor copiado para outro operador)", () => {
    expect(() => decifrar(cifrar("segredo", chave, "totp:a"), chave, "totp:b")).toThrow();
  });

  it("recusa outra chave com erro explícito", () => {
    expect(() => decifrar(cifrar("segredo", chave, "c"), randomBytes(32), "c")).toThrow(/outra chave/);
  });

  it("recusa tag truncada e IV de tamanho errado", () => {
    const [kid, iv, tag, dados] = cifrar("segredo", chave, "c").slice("enc:v2:".length).split(":") as [string, string, string, string];
    const tagCurta = Buffer.from(tag, "base64").subarray(0, 4).toString("base64");
    expect(() => decifrar(`enc:v2:${kid}:${iv}:${tagCurta}:${dados}`, chave, "c")).toThrow(/malformado/);
    const ivCurto = Buffer.from(iv, "base64").subarray(0, 8).toString("base64");
    expect(() => decifrar(`enc:v2:${kid}:${ivCurto}:${tag}:${dados}`, chave, "c")).toThrow(/malformado/);
  });

  it("recusa dado adulterado", () => {
    const valor = cifrar("segredo", chave, "c");
    const partes = valor.split(":");
    const dados = Buffer.from(partes[5] ?? "", "base64");
    dados[0] = (dados[0] ?? 0) ^ 1;
    partes[5] = dados.toString("base64");
    expect(() => decifrar(partes.join(":"), chave, "c")).toThrow();
  });
});
