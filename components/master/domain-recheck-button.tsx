"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import type { RecheckDomainState } from "@/features/master/domains-actions";

/** Master — "Verificar de novo": chama a ação (só vale para MASTER; o suporte nem recebe o botão) e mostra o resultado ao lado. */
export function DomainRecheckButton({ domain, action, label = "Verificar de novo" }: { domain: string; action: () => Promise<RecheckDomainState>; label?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<RecheckDomainState | null>(null);
  return (
    <div className="flex flex-col items-start gap-1.5 md:items-end">
      <button
        aria-label={`${label}: ${domain}`}
        className="inline-flex min-h-11 items-center rounded-lg border border-outline-variant/50 px-4 font-label text-label-md text-on-surface transition-colors hover:border-tertiary/50 disabled:opacity-60"
        data-testid="domain-recheck"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setResult(await action());
            router.refresh();
          })
        }
        type="button"
      >
        {pending ? "Verificando…" : label}
      </button>
      <p aria-live="polite" className={result?.status === "error" ? "font-body text-body-sm text-error" : "font-body text-body-sm text-on-surface-variant"} data-testid="domain-recheck-result" role="status">
        {result?.message ?? ""}
      </p>
    </div>
  );
}
