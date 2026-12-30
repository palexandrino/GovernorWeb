/** Chamada às rotas de API do painel a partir de componentes de cliente. */
export async function chamarApi(url: string, metodo: "POST" | "PATCH" | "DELETE", corpo?: unknown): Promise<{ ok: true; dados: unknown } | { ok: false; erro: string }> {
  try {
    const r = await fetch(url, {
      method: metodo,
      headers: corpo === undefined ? undefined : { "content-type": "application/json" },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const json = (await r.json().catch(() => ({}))) as { erro?: string };
    return r.ok ? { ok: true, dados: json } : { ok: false, erro: json.erro ?? "Não foi possível concluir." };
  } catch {
    return { ok: false, erro: "Sem conexão com o servidor." };
  }
}
