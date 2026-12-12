/** Moldura das telas de login, MFA e escolha de organização. */
export default function CartaoCentral({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/60 p-8 shadow-xl">{children}</div>
    </main>
  );
}
