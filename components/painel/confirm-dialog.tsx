"use client";

import { useEffect, useRef, useState, useTransition } from "react";

/**
 * `<dialog>` nativo (sem dependência nova) — reutilizado por exclusão de
 * categoria e de produto (prompt Etapa 7 §18: "modais/drawers... criar
 * componentes reutilizáveis somente quando necessário"). `onConfirm` é a
 * Server Action já vinculada ao id (ex.: `() => deleteProductAction(id)`).
 */
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel = "Confirmar",
  onConfirm,
  onConfirmed,
  successMessage,
  open,
  onClose,
  returnFocus,
}: {
  /** Sem `trigger`, o diálogo é controlado por `open` (ex.: aberto por um item de menu). */
  trigger?: React.ReactNode;
  title: string;
  description: string;
  confirmLabel?: string;
  onConfirm: () => Promise<{ status: string; message?: string }>;
  onConfirmed?: () => void;
  /** JON-197 — confirmação em texto, exibida só depois da resposta real do servidor. */
  successMessage?: string;
  /** JON-222 etapa 8 — modo controlado: abre quando passa a `true`. */
  open?: boolean;
  /** Chamado sempre que o diálogo fecha (cancelar, Esc ou depois de confirmar). */
  onClose?: () => void;
  /** Para onde o foco volta ao fechar (o item de menu que abriu o diálogo some junto com o menu). */
  returnFocus?: () => HTMLElement | null;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Dois toques rápidos chegam antes de `isPending` re-renderizar: a trava síncrona evita a ação duplicada.
  const running = useRef(false);

  useEffect(() => {
    if (open && dialogRef.current && !dialogRef.current.open) {
      setDone(null);
      setError(null);
      dialogRef.current.showModal();
    }
  }, [open]);

  function handleConfirm() {
    if (running.current) return;
    running.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await onConfirm();
        if (result.status === "error") {
          setError(result.message ?? "Não foi possível concluir a ação.");
          return;
        }
        dialogRef.current?.close();
        if (successMessage) setDone(successMessage);
        onConfirmed?.();
      } catch {
        setError("Sem resposta do servidor. Verifique a conexão.");
      } finally {
        running.current = false;
      }
    });
  }

  return (
    <>
      {trigger !== undefined ? (
        <button
          onClick={() => {
            setDone(null);
            setError(null);
            dialogRef.current?.showModal();
          }}
          type="button"
        >
          {trigger}
        </button>
      ) : null}
      {done ? (
        <span className="font-body text-body-sm text-emerald-400" data-testid="confirm-dialog-success" role="status">
          {done}
        </span>
      ) : null}
      <dialog
        className="w-full max-w-[420px] rounded-xl border border-surface-container-highest bg-surface-container-low p-0 text-on-surface backdrop:bg-black/60"
        onClose={() => {
          onClose?.();
          const target = returnFocus?.();
          if (target) requestAnimationFrame(() => target.focus());
        }}
        ref={dialogRef}
      >
        <div className="flex flex-col gap-4 p-6">
          <h2 className="font-headline text-headline-sm text-on-surface">{title}</h2>
          <p className="font-body text-body-sm text-on-surface-variant">{description}</p>
          {error ? (
            <p className="rounded-lg border border-error/30 bg-error-container/10 px-3 py-2 font-body text-body-sm text-error" role="alert">
              {error} Você pode tentar de novo.
            </p>
          ) : null}
          <div className="mt-2 flex justify-end gap-3">
            <button
              className="rounded-lg px-4 py-2 font-label text-label-md text-on-surface-variant transition-colors hover:text-on-surface"
              onClick={() => dialogRef.current?.close()}
              type="button"
            >
              Cancelar
            </button>
            <button
              className="rounded-lg bg-error px-4 py-2 font-label text-label-md text-on-error transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
              disabled={isPending}
              onClick={handleConfirm}
              type="button"
            >
              {isPending ? "Aguarde…" : confirmLabel}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
