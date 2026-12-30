"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

export function StockQueueRetry() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      className="inline-flex min-h-11 items-center rounded-lg bg-inverse-surface px-4 font-label text-label-md font-semibold text-inverse-on-surface disabled:opacity-60"
      data-testid="home-stock-retry"
      disabled={pending}
      onClick={() => start(() => router.refresh())}
      type="button"
    >
      {pending ? "Conferindo…" : "Tentar de novo"}
    </button>
  );
}
