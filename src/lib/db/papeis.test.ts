import { describe, expect, it } from "vitest";
import { conferirRoleColetor, ErroRoleColetor, ROLE_COLETOR, ROLE_WEB } from "./papeis";

describe("role do coletor (issue #52)", () => {
  it("aceita só governorweb_coletor", () => {
    expect(() => conferirRoleColetor(ROLE_COLETOR)).not.toThrow();
  });

  it("recusa a role da web, a dona e qualquer outra, explicando o que configurar", () => {
    for (const role of [ROLE_WEB, "governorweb_owner", "postgres", "", "governorweb_coletor "]) {
      expect(() => conferirRoleColetor(role)).toThrow(ErroRoleColetor);
    }
    expect(() => conferirRoleColetor(ROLE_WEB)).toThrow(/governorweb_coletor.*coletor\.env\.example/);
  });
});
