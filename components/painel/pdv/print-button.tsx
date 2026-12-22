"use client";

export function PrintButton({ label = "Imprimir" }: { label?: string }) {
  return (
    <button
      className="inline-flex items-center gap-2 rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:bg-surface-container-high print:hidden"
      onClick={() => window.print()}
      type="button"
    >
      <span aria-hidden="true" className="material-symbols-outlined text-base">
        print
      </span>
      {label}
    </button>
  );
}
