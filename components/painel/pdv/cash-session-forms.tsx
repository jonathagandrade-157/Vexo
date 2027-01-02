"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { closeCashSessionAction, openCashSessionAction } from "@/features/pos/actions";
import { describeCashDifference, formatCents, parseMoneyToCents, type PosSessionSummary } from "@/features/pos/schema";

const INPUT_CLASS =
  "w-full rounded-lg border border-outline-variant/50 bg-surface-container-lowest px-3 py-2 font-body text-body-md text-on-surface placeholder:text-on-surface-variant focus:border-primary/50 focus:outline-none";
const PRIMARY_BUTTON =
  "inline-flex items-center justify-center gap-2 rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";

export function OpenCashSessionForm({ registerId = null, registerLabel = null }: { registerId?: string | null; registerLabel?: string | null } = {}) {
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const cents = parseMoneyToCents(amount);

  return (
    <form
      className="flex max-w-md flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (cents === null) {
          setError("Informe o valor inicial da gaveta (use 0 se não houver troco).");
          return;
        }
        setError(null);
        startTransition(async () => {
          const result = await openCashSessionAction({ openingAmountCents: cents, registerId });
          if (result.status === "error") {
            setError(result.message);
            return;
          }
          router.refresh();
        });
      }}
    >
      <div className="flex flex-col gap-1">
        <h2 className="font-headline text-headline-sm text-on-surface">{registerLabel ? `Abrir ${registerLabel}` : "Abrir caixa"}</h2>
        <p className="font-body text-body-sm text-on-surface-variant">Conte o dinheiro da gaveta antes da primeira venda e informe o valor inicial.</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <label className="font-label text-label-md uppercase text-on-surface-variant" htmlFor="pdv-opening">
          Valor inicial
        </label>
        <input
          className={INPUT_CLASS}
          id="pdv-opening"
          inputMode="decimal"
          onChange={(e) => setAmount(e.target.value)}
          placeholder="0,00"
          type="text"
          value={amount}
        />
      </div>
      {error ? (
        <p className="font-body text-body-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
      <button className={PRIMARY_BUTTON} disabled={isPending} type="submit">
        {isPending ? "Abrindo…" : "Abrir caixa"}
      </button>
    </form>
  );
}

function SummaryRow({ label, value, strong, testId }: { label: string; value: string; strong?: boolean; testId?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <dt className="font-body text-body-sm text-on-surface-variant">{label}</dt>
      <dd className={strong ? "font-label text-label-lg text-on-surface" : "font-body text-body-md text-on-surface"} data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

export function CashSessionSummaryList({ summary }: { summary: PosSessionSummary }) {
  return (
    <dl className="flex flex-col divide-y divide-outline-variant/20">
      <SummaryRow label="Valor inicial" value={formatCents(summary.openingCents)} />
      <SummaryRow label="Vendas em dinheiro" value={formatCents(summary.cashSalesCents)} />
      <SummaryRow label="Dinheiro esperado na gaveta" strong testId="pdv-expected-cash" value={formatCents(summary.expectedCashCents)} />
      <SummaryRow label="Pix (registrado pelo operador)" testId="pdv-pix-total" value={formatCents(summary.pixCents)} />
      <SummaryRow label="Cartão (registrado pelo operador)" testId="pdv-card-total" value={formatCents(summary.cardCents)} />
      <SummaryRow label="Vendas no caixa" value={String(summary.saleCount)} />
    </dl>
  );
}

export function CloseCashSessionForm({ summary }: { summary: PosSessionSummary }) {
  const router = useRouter();
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const countedCents = parseMoneyToCents(counted);

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (countedCents === null) {
          setError("Informe o valor contado na gaveta.");
          return;
        }
        setError(null);
        startTransition(async () => {
          const result = await closeCashSessionAction({ cashSessionId: summary.id, countedCashCents: countedCents, note: note.trim() || undefined });
          if (result.status === "error") {
            setError(result.message);
            return;
          }
          router.push(`/painel/pdv/caixas/${summary.id}`);
        });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label className="font-label text-label-md uppercase text-on-surface-variant" htmlFor="pdv-counted">
          Dinheiro contado na gaveta
        </label>
        <input
          className={INPUT_CLASS}
          id="pdv-counted"
          inputMode="decimal"
          onChange={(e) => setCounted(e.target.value)}
          placeholder="0,00"
          type="text"
          value={counted}
        />
      </div>
      {countedCents !== null ? (
        <dl className="flex flex-col divide-y divide-outline-variant/20">
          <SummaryRow label="Esperado" value={formatCents(summary.expectedCashCents)} />
          <SummaryRow label="Contado" value={formatCents(countedCents)} />
          <SummaryRow label="Diferença" strong testId="pdv-close-difference" value={describeCashDifference(countedCents - summary.expectedCashCents)} />
        </dl>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <label className="font-label text-label-md uppercase text-on-surface-variant" htmlFor="pdv-close-note">
          Observação (opcional)
        </label>
        <textarea className={INPUT_CLASS} id="pdv-close-note" maxLength={500} onChange={(e) => setNote(e.target.value)} rows={2} value={note} />
      </div>
      {error ? (
        <p className="font-body text-body-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
      <button className={PRIMARY_BUTTON} disabled={isPending} type="submit">
        {isPending ? "Fechando…" : "Fechar caixa"}
      </button>
    </form>
  );
}
