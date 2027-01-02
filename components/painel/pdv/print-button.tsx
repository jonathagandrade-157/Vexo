"use client";
import { Icon } from "@/components/ui/icon";

export function PrintButton({ label = "Imprimir" }: { label?: string }) {
  return (
    <button
      className="inline-flex items-center gap-2 rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:bg-surface-container-high print:hidden"
      onClick={() => window.print()}
      type="button"
    >
      <Icon name="print" size={18} />
      {label}
    </button>
  );
}
