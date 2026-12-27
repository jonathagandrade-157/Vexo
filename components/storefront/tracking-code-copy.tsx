"use client";

import { useState } from "react";

/**
 * Copia o código de rastreio. O código também fica visível e selecionável
 * ao lado (funciona sem JavaScript); se a área de transferência estiver
 * bloqueada, o aviso pede para copiar à mão.
 */
export function TrackingCodeCopy({ code }: { code: string }) {
  const [state, setState] = useState<"idle" | "ok" | "manual">("idle");
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-outline-variant/50 px-3 font-label text-label-md text-on-surface transition-colors hover:border-[var(--store-primary)]/60"
        data-testid="tracking-copy"
        onClick={() => {
          if (!navigator.clipboard) {
            setState("manual");
            return;
          }
          navigator.clipboard.writeText(code).then(
            () => {
              setState("ok");
              setTimeout(() => setState("idle"), 2500);
            },
            () => setState("manual"),
          );
        }}
        type="button"
      >
        <span aria-hidden className="material-symbols-outlined text-[18px]">
          {state === "ok" ? "check" : "content_copy"}
        </span>
        {state === "ok" ? "Copiado" : "Copiar código"}
      </button>
      <span aria-live="polite" className="sr-only">
        {state === "ok" ? `Código ${code} copiado.` : ""}
      </span>
      {/* Falha na cópia: o aviso aparece na tela (e é lido por leitor de tela), não só para quem usa leitor. */}
      <span aria-live="polite" className="font-body text-body-sm text-error" data-testid="tracking-copy-failed" role="status">
        {state === "manual" ? "Não deu para copiar. Selecione o código e copie." : ""}
      </span>
    </span>
  );
}
