"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { buttonClassName } from "@/components/ui/button";
import { PhaseLabels, useActionPhase } from "@/components/ui/phase-labels";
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
  const [running, setRunning] = useState<"toggle" | "limits" | null>(null);
  const togglePhase = useActionPhase(pending && running === "toggle", running === "toggle" ? message : null, message?.kind === "success");
  const limitsPhase = useActionPhase(pending && running === "limits", running === "limits" ? message : null, message?.kind === "success");

  const run = (which: "toggle" | "limits", action: () => Promise<{ ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string> }>, success: string) => {
    setRunning(which);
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
  };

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
          className={buttonClassName({ variant: "secondary" })}
          data-phase={togglePhase}
          data-testid="coupon-toggle-status"
          disabled={pending}
          onClick={() =>
            run("toggle", () => setCouponStatusAction(couponId, status === "active" ? "paused" : "active"), status === "active" ? `Cupom ${code} pausado.` : `Cupom ${code} reativado.`)
          }
          type="button"
        >
          <PhaseLabels pendingLabel={status === "active" ? "Pausando…" : "Reativando…"} phase={togglePhase === "success" ? "ready" : togglePhase} phases={["ready", "working", "failed"]}>
            {status === "active" ? "Pausar" : "Reativar"}
          </PhaseLabels>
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
            run("limits", () => updateCouponLimitsAction(couponId, values), `Limites do cupom ${code} salvos.`);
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
          <div>
            <button className={buttonClassName()} data-phase={limitsPhase} data-testid="coupon-limits-save" disabled={pending} type="submit">
              <PhaseLabels phase={limitsPhase} phases={["ready", "working", "success", "failed"]}>
                Salvar limites
              </PhaseLabels>
            </button>
          </div>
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
