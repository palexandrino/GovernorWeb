"use client";

import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

export default function FormularioMfa({ configurado }: { configurado: boolean }) {
  const { update } = useSession();
  const router = useRouter();
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [segredo, setSegredo] = useState<string | null>(null);
  const [codigo, setCodigo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);

  async function configurar() {
    setCarregando(true);
    setErro(null);
    const resposta = await fetch("/api/mfa/configurar", { method: "POST" });
    setCarregando(false);
    if (!resposta.ok) {
      setErro("Não foi possível gerar o código. Tente novamente em alguns minutos.");
      return;
    }
    const dados = (await resposta.json()) as { qrCode: string; segredo: string };
    setQrCode(dados.qrCode);
    setSegredo(dados.segredo);
  }

  async function verificar(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(codigo)) {
      setErro("Digite os 6 dígitos do aplicativo autenticador.");
      return;
    }
    setCarregando(true);
    setErro(null);
    const sessao = await update({ acao: "verificarTotp", codigo });
    setCarregando(false);
    if (sessao?.operador?.mfaVerificado) {
      router.replace("/organizacao");
      router.refresh();
      return;
    }
    setCodigo("");
    setErro("Código incorreto, expirado ou já usado. Após várias tentativas, o acesso é bloqueado por alguns minutos.");
  }

  const mostrarCampo = configurado || qrCode !== null;

  return (
    <div className="mt-6 space-y-5">
      {!configurado && !qrCode ? (
        <button
          type="button"
          onClick={configurar}
          disabled={carregando}
          className="w-full rounded-lg bg-marca-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-marca-500 disabled:opacity-60"
        >
          {carregando ? "Gerando…" : "Configurar o aplicativo autenticador"}
        </button>
      ) : null}

      {qrCode ? (
        <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950 p-4 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- data URL gerada no servidor */}
          <img src={qrCode} alt="QR code para o aplicativo autenticador" className="mx-auto rounded-lg bg-white p-2" width={220} height={220} />
          <p className="text-xs text-slate-400">
            Sem câmera? Digite a chave: <code className="break-all font-mono text-marca-300">{segredo}</code>
          </p>
        </div>
      ) : null}

      {mostrarCampo ? (
        <form onSubmit={verificar} className="space-y-3">
          <label htmlFor="codigo" className="block text-sm font-medium text-slate-300">
            Código de 6 dígitos
          </label>
          <input
            id="codigo"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={codigo}
            onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-center font-mono text-lg tracking-[0.5em] text-white outline-none focus:border-marca-500"
          />
          <button
            type="submit"
            disabled={carregando}
            className="w-full rounded-lg bg-marca-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-marca-500 disabled:opacity-60"
          >
            {carregando ? "Verificando…" : "Verificar"}
          </button>
        </form>
      ) : null}

      {erro ? (
        <p role="alert" className="rounded-lg border border-red-800/60 bg-red-950/40 p-3 text-sm text-red-200">
          {erro}
        </p>
      ) : null}
    </div>
  );
}
