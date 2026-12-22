"use client";

export function PrintButton() {
  return (
    <button className="rounded-lg bg-primary px-4 py-2.5 font-label text-label-md text-on-primary print:hidden" onClick={() => window.print()} type="button">
      Imprimir
    </button>
  );
}
