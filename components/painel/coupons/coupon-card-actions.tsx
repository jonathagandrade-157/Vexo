"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { setCouponStatusAction, updateCouponLimitsAction } from "@/features/coupons/panel-actions";

const input =
  "min-h-11 w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface aria-[invalid=true]:border-error";

/** Pausar/reativar e alterar limites de um cupom. O limite total nunca fica abaixo dos usos (o banco recusa). */
export function CouponCardActions({
  couponId,
  code,
  status,
  usesCount,
  initial,
}: {
  couponId: string;
  code: string;
  status: "active" | "paused";
  usesCount: number;
  initial: { usageLimit: string; perCustomerLimit: string; endsLocal: string };
}) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [pending, start] = useTransition();

  const run = (action: () => Promise<{ ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string> }>, success: string) =>
    start(async () => {
      const result = await action();
      if (!result.ok) {
        setFieldErrors(result.fieldErrors ?? {});
        setMessage({ kind: "error", text: result.error });
        return;
      }
      setFieldErrors({});
      setMessage({ kind: "success", text: success });
      router.refresh();
    });

  const field = (key: keyof typeof values, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="font-label text-label-md text-on-surface">{label}</span>
      <input
        aria-invalid={fieldErrors[key] ? true : undefined}
        className={input}
        data-testid={`coupon-limits-${key}`}
        onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
        value={values[key]}
        {...props}
      />
      {fieldErrors[key] ? <span className="font-body text-body-sm text-error">{fieldErrors[key]}</span> : null}
    </label>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          className="min-h-11 rounded-lg border border-outline-variant/50 px-4 font-label text-label-md text-on-surface hover:border-primary/50 disabled:opacity-60"
          data-testid="coupon-toggle-status"
          disabled={pending}
          onClick={() =>
            run(() => setCouponStatusAction(couponId, status === "active" ? "paused" : "active"), status === "active" ? `Cupom ${code} pausado.` : `Cupom ${code} reativado.`)
          }
          type="button"
        >
          {status === "active" ? "Pausar" : "Reativar"}
        </button>
      </div>
      <details className="group rounded-lg border border-outline-variant/30">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 font-label text-label-md text-on-surface [&::-webkit-details-marker]:hidden" data-testid="coupon-limits-toggle">
          Alterar limites e fim
          <span aria-hidden className="material-symbols-outlined text-xl text-on-surface-variant transition-transform group-open:rotate-180">
            expand_more
          </span>
        </summary>
        <form
          className="flex flex-col gap-3 border-t border-outline-variant/30 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => updateCouponLimitsAction(couponId, values), `Limites do cupom ${code} salvos.`);
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            {field("usageLimit", "Limite total", { inputMode: "numeric", min: usesCount || 1 })}
            {field("perCustomerLimit", "Por cliente", { inputMode: "numeric" })}
            {field("endsLocal", "Termina em", { type: "datetime-local" })}
          </div>
          <p className="font-body text-body-sm text-on-surface-variant">
            Já usado {usesCount} {usesCount === 1 ? "vez" : "vezes"}: o limite total não pode ficar abaixo disso. Código, tipo e valor não mudam.
          </p>
          <button className="min-h-11 w-fit rounded-lg bg-primary px-4 py-2.5 font-label text-label-md text-on-primary disabled:opacity-60" data-testid="coupon-limits-save" disabled={pending} type="submit">
            Salvar limites
          </button>
        </form>
      </details>
      {message ? (
        <p className={`font-body text-body-sm ${message.kind === "error" ? "text-error" : "text-primary"}`} data-testid="coupon-card-message" role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
