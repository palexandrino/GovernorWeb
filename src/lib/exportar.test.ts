import { describe, expect, it } from "vitest";
import { celulaCsv, paraCsv } from "./exportar";

describe("exportação CSV", () => {
  it("neutraliza fórmulas e escapa aspas e separadores", () => {
    expect(celulaCsv("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(celulaCsv("+55 21")).toBe("'+55 21");
    expect(celulaCsv("-1")).toBe("'-1");
    expect(celulaCsv("a,b")).toBe('"a,b"');
    expect(celulaCsv(null)).toBe("");
  });

  it("neutraliza fórmula depois de espaços e com sinais de largura cheia", () => {
    expect(celulaCsv("  =1+1")).toBe("'  =1+1");
    expect(celulaCsv("\uFF1DSOMA(A1)")).toBe("'\uFF1DSOMA(A1)");
    expect(celulaCsv("texto comum")).toBe("texto comum");
  });

  it("monta o arquivo com BOM e CRLF", () => {
    expect(paraCsv(["a", "b"], [[1, "x"]])).toBe("\uFEFFa,b\r\n1,x\r\n");
  });
});
