/** Identidade visual: mesmo desenho do GRCWeb, com teal no lugar do índigo. */
export default function Marca({ subtitulo }: { subtitulo?: string }) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-8 w-8 select-none items-center justify-center rounded-lg bg-marca-600 text-sm font-bold text-white">
        G
      </div>
      <div>
        <p className="text-base font-semibold tracking-tight text-white">GovernorWeb</p>
        {subtitulo ? <p className="text-xs font-medium text-slate-400">{subtitulo}</p> : null}
      </div>
    </div>
  );
}
