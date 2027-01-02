"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { undoImportAction } from "@/features/product-import/actions";

export function UndoLastButton({ batchId, undone }: { batchId: string; undone: boolean }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <span className="flex flex-col items-start gap-1">
      {undone ? null : confirming ? (
        <span className="flex flex-wrap items-center gap-2">
          <button
            className="rounded-button bg-error px-3 py-1.5 font-label text-label-md text-on-error disabled:opacity-60"
            data-testid="history-undo-confirm"
            disabled={pending}
            onClick={() => start(async () => {
              const r = await undoImportAction(batchId);
              setMessage(r.status === "undone" ? `Desfeita: ${r.removed} removidos, ${r.restored} restaurados${r.kept ? `, ${r.kept} mantidos` : ""}.` : r.message);
              setConfirming(false);
              router.refresh();
            })}
            type="button"
          >
            {pending ? "Desfazendo…" : "Sim, desfazer"}
          </button>
          <button className="font-label text-label-md text-on-surface-variant underline" onClick={() => setConfirming(false)} type="button">Cancelar</button>
        </span>
      ) : (
        <button className="font-label text-label-md text-primary underline" data-testid="history-undo" onClick={() => setConfirming(true)} type="button">Desfazer</button>
      )}
      {message ? <span className="font-body text-body-sm text-on-surface-variant" data-testid="history-undo-message" role="status">{message}</span> : null}
    </span>
  );
}
