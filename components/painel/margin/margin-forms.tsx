"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { backfillMarginsAction, saveFeeRuleAction, setMissingCostAction } from "@/features/margin/margin-actions";

const input = "w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface";
const primary = "rounded-lg bg-primary px-4 py-2.5 font-label text-label-md text-on-primary disabled:opacity-60";
const secondary = "rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:border-primary/50 disabled:opacity-60";

type Msg = { kind: "error" | "success"; text: string } | null;

function Message({ value, testId }: { value: Msg; testId: string }) {
  if (!value) return null;
  return (
    <p className={`font-body text-body-sm ${value.kind === "error" ? "text-error" : "text-primary"}`} data-testid={testId} role={value.kind === "error" ? "alert" : "status"}>
      {value.text}
    </p>
  );
}

export function FeeRuleForm({
  channel,
  label,
  initial,
}: {
  channel: string;
  label: string;
  initial: { commission: string; fixedFee: string; shippingCost: string; withheld: boolean; refundOnReturn: boolean };
}) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-outline-variant/30 p-3"
      data-testid={`fee-rule-${channel}`}
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveFeeRuleAction({ channel, ...values });
          setMessage(r.ok ? { kind: "success", text: "Regra salva. Vale para as próximas vendas; as anteriores mantêm a taxa da época." } : { kind: "error", text: r.error });
          if (r.ok) router.refresh();
        });
      }}
    >
      <p className="font-label text-label-lg text-on-surface">{label}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex min-w-0 flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Comissão (%)</span>
          <input className={input} data-testid={`fee-commission-${channel}`} inputMode="decimal" onChange={(e) => setValues((v) => ({ ...v, commission: e.target.value }))} value={values.commission} />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Taxa fixa por pedido (R$)</span>
          <input className={input} inputMode="decimal" onChange={(e) => setValues((v) => ({ ...v, fixedFee: e.target.value }))} value={values.fixedFee} />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Frete assumido por pedido (R$)</span>
          <input className={input} data-testid={`fee-shipping-${channel}`} inputMode="decimal" onChange={(e) => setValues((v) => ({ ...v, shippingCost: e.target.value }))} value={values.shippingCost} />
        </label>
      </div>
      <label className="flex items-start gap-2 font-body text-body-sm text-on-surface">
        <input checked={values.withheld} className="mt-1" data-testid={`fee-withheld-${channel}`} onChange={(e) => setValues((v) => ({ ...v, withheld: e.target.checked }))} type="checkbox" />
        Comissão, taxa e frete já vêm descontados do repasse (marketplace)
      </label>
      <label className="flex items-start gap-2 font-body text-body-sm text-on-surface">
        <input checked={values.refundOnReturn} className="mt-1" onChange={(e) => setValues((v) => ({ ...v, refundOnReturn: e.target.checked }))} type="checkbox" />
        Na devolução, o canal devolve a comissão proporcional
      </label>
      <div className="flex flex-col gap-2">
        <button className={`${primary} w-fit`} data-testid={`fee-save-${channel}`} disabled={pending} type="submit">
          Salvar regra
        </button>
        <Message testId={`fee-message-${channel}`} value={message} />
      </div>
    </form>
  );
}

export function MissingCostForm({ lineId, testId }: { lineId: string; testId: string }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="flex min-w-0 flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await setMissingCostAction(lineId, value);
          setMessage(r.ok ? { kind: "success", text: r.data } : { kind: "error", text: r.error });
          if (r.ok) router.refresh();
        });
      }}
    >
      <label className="flex min-w-0 flex-col gap-1">
        <span className="font-label text-label-sm text-on-surface-variant">Custo unitário (R$)</span>
        <input className={`${input} min-h-11 w-32`} data-testid={`${testId}-input`} inputMode="decimal" onChange={(e) => setValue(e.target.value)} placeholder="0,00" value={value} />
      </label>
      <button className={`${secondary} min-h-11`} data-testid={`${testId}-save`} disabled={pending} type="submit">
        Informar custo
      </button>
      <Message testId={`${testId}-message`} value={message} />
    </form>
  );
}

export function BackfillButton({ from }: { from: string }) {
  const router = useRouter();
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col gap-1">
      <button
        className={`${secondary} w-fit`}
        data-testid="margin-backfill"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await backfillMarginsAction(from);
            setMessage(r.ok ? { kind: "success", text: r.data } : { kind: "error", text: r.error });
            if (r.ok) router.refresh();
          })
        }
        type="button"
      >
        Calcular vendas anteriores do período
      </button>
      <Message testId="margin-backfill-message" value={message} />
    </div>
  );
}
