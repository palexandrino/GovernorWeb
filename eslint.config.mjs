import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import security from "eslint-plugin-security";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  security.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "react/no-danger": "error",
    },
  },
  {
    // Proíbe SQL cru não parametrizado em todo o código.
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[property.name=/^\\$(queryRawUnsafe|executeRawUnsafe)$/]",
          message: "SQL cru não parametrizado é proibido. Use $queryRaw/$executeRaw com template.",
        },
      ],
    },
  },
  {
    // Coletores só saem para a rede pelo cliente somente leitura.
    files: ["src/lib/coleta/**/*.ts", "src/coletores/**/*.ts", "src/lib/ancora/**/*.ts", "src/lib/plataforma/**/*.ts", "src/lib/alertas/**/*.ts", "src/lib/drift/**/*.ts", "src/lib/deteccao/**/*.ts"],
    ignores: ["src/lib/coleta/http-somente-leitura.ts", "**/*.test.ts"],
    rules: {
      "no-restricted-globals": ["error", { name: "fetch", message: "Use fetchSomenteLeitura (src/lib/coleta/http-somente-leitura.ts)." }],
      "no-restricted-imports": [
        "error",
        {
          paths: [
            ...["undici", "axios", "node-fetch", "got", "node:http", "node:https", "http", "https", "node:tls", "tls", "node:http2", "http2", "node:dgram", "dgram", "nodemailer"].map((name) => ({
              name,
              message: "Use fetchSomenteLeitura (src/lib/coleta/http-somente-leitura.ts).",
            })),
            // node:net: validar IP (isIP) é permitido; abrir conexão TCP, não.
            ...["node:net", "net"].map((name) => ({
              name,
              importNames: ["default", "connect", "createConnection", "Socket", "createServer", "Server"],
              message: "Conexão TCP crua não é permitida aqui (use os clientes de src/lib/alertas ou fetchSomenteLeitura).",
            })),
          ],
        },
      ],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "src/generated/**", "coverage/**"]),
]);

export default eslintConfig;
