/**
 * Testemunha da âncora na web (issue #52): liga a conferência ao banco (role da web) e ao Blob
 * (identidade gerenciada da web, só leitura). Ver testemunha.ts.
 *
 * Desenvolvimento: sem o Blob, a web pode conferir o mesmo arquivo JSONL que o coletor grava com o
 * destino `arquivo` (GW_ANCORA_ARQUIVO). Em produção, só o Blob vale.
 */
import "server-only";
import { open } from "node:fs/promises";
import { cabecaAuditoriaDaOrganizacao, lerLinhasAuditoria, tipoTabelaAuditoria } from "@/lib/db/prisma";
import { extrairAncoras } from "./documento";
import type { LeituraBlob } from "./destinos";
import { testemunharComCache, type Testemunho } from "./testemunha";

/** Limite de leitura do arquivo de desenvolvimento (não é caminho de produção). */
const MAX_ARQUIVO_BYTES = 10 * 1024 * 1024;

async function lerArquivoDeDesenvolvimento(caminho: string): Promise<LeituraBlob> {
  // Um só descritor e leitura limitada a MAX+1 bytes: sem stat antes do read, não há janela entre
  // conferir o tamanho e ler (TOCTOU); o limite vale para o que foi de fato lido.
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- caminho fixo da configuração (GW_ANCORA_ARQUIVO), só fora de produção
  const arquivo = await open(caminho, "r");
  let texto: string;
  try {
    const buffer = Buffer.alloc(MAX_ARQUIVO_BYTES + 1);
    let lidos = 0;
    while (lidos < buffer.length) {
      const { bytesRead } = await arquivo.read(buffer, lidos, buffer.length - lidos, null);
      if (bytesRead === 0) break;
      lidos += bytesRead;
    }
    if (lidos > MAX_ARQUIVO_BYTES) throw new Error("arquivo de âncoras grande demais");
    texto = buffer.subarray(0, lidos).toString("utf8");
  } finally {
    await arquivo.close();
  }
  const { ancoras, invalidas } = extrairAncoras(texto);
  return { ancoras, anomalias: invalidas ? [`${invalidas} linha(s) inválida(s) no arquivo de âncoras`] : [] };
}

export function testemunhaDaOrganizacao(organizacaoId: string): Promise<Testemunho> {
  const arquivo = process.env.NODE_ENV !== "production" && !process.env.GW_ANCORA_BLOB_URL ? process.env.GW_ANCORA_ARQUIVO : undefined;
  return testemunharComCache(organizacaoId, {
    url: process.env.GW_ANCORA_BLOB_URL || (arquivo ? `arquivo:${arquivo}` : undefined),
    clientId: process.env.GW_AZURE_CLIENT_ID,
    ...(arquivo ? { lerAncoras: () => lerArquivoDeDesenvolvimento(arquivo) } : {}),
    leitor: {
      tipoTabela: tipoTabelaAuditoria,
      linhas: lerLinhasAuditoria,
      async cabecas() {
        const seq = await cabecaAuditoriaDaOrganizacao(organizacaoId);
        return seq === null ? [] : [{ organizacaoId, seq }];
      },
    },
  });
}
