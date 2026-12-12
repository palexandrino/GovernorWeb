import { describe, expect, it } from "vitest";
import { avaliarRequisicao, ErroRequisicaoBloqueada } from "./politica-leitura";

const bloqueia = (metodo: string, url: string, corpo?: unknown) =>
  expect(() => avaliarRequisicao(metodo, url, corpo)).toThrow(ErroRequisicaoBloqueada);

describe("política somente leitura: o que passa", () => {
  it("permite GET no Microsoft Graph", () => {
    expect(avaliarRequisicao("GET", "https://graph.microsoft.com/v1.0/users?$top=10").tipo).toBe("leitura");
  });

  it("permite $batch do Graph só com GET relativos", () => {
    const corpo = { requests: [{ id: "1", method: "GET", url: "/users" }, { id: "2", method: "get", url: "/groups" }] };
    expect(avaliarRequisicao("POST", "https://graph.microsoft.com/v1.0/$batch", corpo).tipo).toBe("consulta");
  });

  it("permite consulta ao Azure Resource Graph", () => {
    const corpo = { query: "Resources | project id, type" };
    expect(
      avaliarRequisicao("POST", "https://management.azure.com/providers/Microsoft.ResourceGraph/resources", corpo).tipo,
    ).toBe("consulta");
  });

  it("permite consulta de custo por subscription", () => {
    const url = "https://management.azure.com/subscriptions/0000-1111/providers/Microsoft.CostManagement/query";
    expect(avaliarRequisicao("POST", url, { type: "ActualCost", timeframe: "MonthToDate" }).tipo).toBe("consulta");
  });

  it("permite obter token do próprio GovernorWeb", () => {
    expect(
      avaliarRequisicao("POST", "https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token", "grant_type=x").tipo,
    ).toBe("token");
  });

  it("permite GET na Directory API do Google", () => {
    expect(avaliarRequisicao("GET", "https://admin.googleapis.com/admin/directory/v1/users?customer=my_customer").tipo).toBe(
      "leitura",
    );
  });
});

describe("política somente leitura: o que é bloqueado", () => {
  it("bloqueia métodos de escrita em qualquer host", () => {
    for (const metodo of ["PUT", "PATCH", "DELETE"]) {
      bloqueia(metodo, "https://graph.microsoft.com/v1.0/users/abc");
    }
  });

  it("bloqueia POST de criação no Graph", () => {
    bloqueia("POST", "https://graph.microsoft.com/v1.0/users", { displayName: "x" });
  });

  it("bloqueia $batch que esconde um PATCH ou DELETE", () => {
    bloqueia("POST", "https://graph.microsoft.com/v1.0/$batch", {
      requests: [
        { id: "1", method: "GET", url: "/users" },
        { id: "2", method: "PATCH", url: "/users/abc" },
      ],
    });
    bloqueia("POST", "https://graph.microsoft.com/v1.0/$batch", { requests: [{ id: "1", method: "DELETE", url: "/users/abc" }] });
  });

  it("bloqueia $batch com URL absoluta ou travessia", () => {
    bloqueia("POST", "https://graph.microsoft.com/v1.0/$batch", {
      requests: [{ id: "1", method: "GET", url: "https://evil.example/x" }],
    });
    bloqueia("POST", "https://graph.microsoft.com/v1.0/$batch", { requests: [{ id: "1", method: "GET", url: "/users/../me" }] });
  });

  it("bloqueia $batch vazio ou acima de 20 itens", () => {
    bloqueia("POST", "https://graph.microsoft.com/v1.0/$batch", { requests: [] });
    const muitos = Array.from({ length: 21 }, (_, i) => ({ id: String(i), method: "GET", url: "/users" }));
    bloqueia("POST", "https://graph.microsoft.com/v1.0/$batch", { requests: muitos });
  });

  it("bloqueia POST de ação no ARM (ex.: desligar VM)", () => {
    bloqueia(
      "POST",
      "https://management.azure.com/subscriptions/s/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm/powerOff",
    );
  });

  it("bloqueia consulta ao Resource Graph sem texto", () => {
    bloqueia("POST", "https://management.azure.com/providers/Microsoft.ResourceGraph/resources", {});
  });

  it("bloqueia HTTP sem TLS", () => {
    bloqueia("GET", "http://graph.microsoft.com/v1.0/users");
  });

  it("bloqueia host fora da allowlist, inclusive variações enganosas", () => {
    bloqueia("GET", "https://evil.example/v1.0/users");
    bloqueia("GET", "https://graph.microsoft.com.evil.example/v1.0/users");
    bloqueia("GET", "https://graph.microsoft.com./v1.0/users");
    bloqueia("GET", "https://169.254.169.254/metadata/instance");
  });

  it("bloqueia credencial embutida, porta diferente e fragmento", () => {
    bloqueia("GET", "https://user:pass@graph.microsoft.com/v1.0/users");
    bloqueia("GET", "https://graph.microsoft.com:8443/v1.0/users");
    bloqueia("GET", "https://graph.microsoft.com/v1.0/users#x");
  });

  it("bloqueia travessia de caminho codificada", () => {
    bloqueia("GET", "https://admin.googleapis.com/admin/directory/v1/%2e%2e/%2e%2e/storage/v1/b");
    bloqueia("GET", "https://graph.microsoft.com/v1.0/users%2F..%2Fme");
    bloqueia("GET", "https://graph.microsoft.com/v1.0/users/..\\me");
  });

  it("bloqueia GET com corpo", () => {
    bloqueia("GET", "https://graph.microsoft.com/v1.0/users", { x: 1 });
  });

  it("bloqueia caminho do Google fora das APIs de leitura", () => {
    bloqueia("GET", "https://admin.googleapis.com/admin/datatransfer/v1/transfers");
  });

  it("bloqueia $batch com chave extra ou variação de maiúsculas (contrabando)", () => {
    bloqueia("POST", "https://graph.microsoft.com/v1.0/$batch", {
      requests: [{ id: "1", method: "GET", url: "/users/x", Method: "DELETE" }],
    });
    bloqueia("POST", "https://graph.microsoft.com/v1.0/$batch", {
      requests: [{ id: "1", method: "GET", url: "/users/x", body: { accountEnabled: false } }],
    });
    bloqueia("POST", "https://graph.microsoft.com/v1.0/$batch", {
      requests: [{ id: "1", method: "GET", url: "/users", headers: { "X-HTTP-Method-Override": "DELETE" } }],
    });
  });

  it("envia o $batch re-serializado a partir do objeto validado", () => {
    const bruto = '{"requests":[{"id":"1","method":"get","url":"/users"}],"requests":[{"id":"1","method":"GET","url":"/me"}]}';
    const avaliada = avaliarRequisicao("POST", "https://graph.microsoft.com/v1.0/$batch", bruto);
    expect(avaliada.corpoParaEnvio).toBe('{"requests":[{"id":"1","method":"GET","url":"/me"}]}');
  });

  it("bloqueia consulta de custo ou Resource Graph com campos fora do esquema", () => {
    const custo = "https://management.azure.com/subscriptions/s/providers/Microsoft.CostManagement/query";
    bloqueia("POST", custo, { type: "ActualCost", timeframe: "MonthToDate", acao: "x" });
    bloqueia("POST", custo, {});
    bloqueia("POST", "https://management.azure.com/providers/Microsoft.ResourceGraph/resources", { query: "Resources", extra: 1 });
  });

  it("bloqueia caracteres de controle e pontos disfarçados no caminho", () => {
    bloqueia("GET", "https://graph.microsoft.com/v1.0/users/.\n./.\t./beta/x");
    bloqueia("GET", "https://graph.microsoft.com/v1.0/users/%2E%2E/me");
    bloqueia("GET", "https://graph.microsoft.com/v1.0/users/./me");
  });

  it("bloqueia pedido de token com corpo que não é formulário", () => {
    bloqueia("POST", "https://oauth2.googleapis.com/token", { grant_type: "x" });
  });

  it("bloqueia barra invertida no host e codificação dupla", () => {
    bloqueia("GET", "https://graph.microsoft.com\\v1.0\\users");
    bloqueia("GET", "https://graph.microsoft.com/v1.0/users/%252e%252e/me");
  });
});
