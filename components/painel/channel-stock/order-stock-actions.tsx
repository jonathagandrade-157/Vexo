"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import { reprocessOrderStockAction, resolveStockReviewAction } from "@/features/sales-channels/stock-actions";

export function ReprocessOrderButton({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <button
        className="w-fit rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-md text-on-surface transition-colors hover:border-primary/50 disabled:opacity-60"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await reprocessOrderStockAction({ orderId });
            setMessage(result.ok ? { ok: true, text: result.message ?? "Pedido reprocessado." } : { ok: false, text: result.error });
            router.refresh();
          })
        }
        type="button"
      >
        {pending ? "Reprocessando…" : "Reprocessar estoque"}
      </button>
      {message ? (
        <p className={`font-body text-body-sm ${message.ok ? "text-emerald-500" : "text-error"}`} role="status">
          {message.text}
        </p>
      ) : null}
    </div>
  );
}

/** Decisão sobre um pedido em revisão: devolver ao estoque ou manter a baixa. */
export function ReviewDecision({ orderId, canRestock }: { orderId: string; canRestock: boolean }) {
  const router = useRouter();
  return (
    <div className="flex flex-wrap gap-3">
      {canRestock ? (
        <ConfirmDialog
          confirmLabel="Devolver ao estoque"
          description="Confirme que a mercadoria voltou e está disponível. A quantidade baixada volta, uma única vez, para a mesma variação da baixa original."
          onConfirm={async () => {
            const result = await resolveStockReviewAction({ orderId, decision: "restock" });
            return result.ok ? { status: "success" } : { status: "error", message: result.error };
          }}
          onConfirmed={() => router.refresh()}
          title="Devolver ao estoque"
          trigger={
            <span className="w-fit rounded-lg bg-primary-container px-4 py-2 font-label text-label-md text-on-primary-container transition-colors hover:brightness-110">
              Devolver ao estoque
            </span>
          }
        />
      ) : null}
      <ConfirmDialog
        confirmLabel="Manter baixa"
        description="A baixa feita por esta venda continua valendo e a revisão é encerrada."
        onConfirm={async () => {
          const result = await resolveStockReviewAction({ orderId, decision: "keep" });
          return result.ok ? { status: "success" } : { status: "error", message: result.error };
        }}
        onConfirmed={() => router.refresh()}
        title="Manter baixa"
        trigger={
          <span className="w-fit rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-md text-on-surface transition-colors hover:border-primary/50">
            Manter baixa
          </span>
        }
      />
    </div>
  );
}
