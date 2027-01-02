"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { buttonClassName } from "@/components/ui/button";
import { PhaseLabels, useActionPhase } from "@/components/ui/phase-labels";
import { createCouponAction } from "@/features/coupons/panel-actions";
import type { FreeShippingReadiness } from "@/features/coupons/free-shipping-readiness";

const input =
  "min-h-11 w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface aria-[invalid=true]:border-error";

type Kind = "percent" | "fixed" | "free_shipping";
type Values = {
  code: string;
  kind: Kind;
  percentOff: string;
  amountOff: string;
  minSubtotal: string;
  startsLocal: string;
  endsLocal: string;
  usageLimit: string;
  perCustomerLimit: string;
};

const EMPTY: Values = { code: "", kind: "percent", percentOff: "", amountOff: "", minSubtotal: "", startsLocal: "", endsLocal: "", usageLimit: "", perCustomerLimit: "" };

const KIND_OPTIONS: Array<{ value: Kind; label: string }> = [
  { value: "percent", label: "Percentual" },
  { value: "fixed", label: "Valor fixo" },
  { value: "free_shipping", label: "Frete grátis" },
];

/** Criação de cupom. Depois de criado, código, tipo e valor não mudam (só limites, fim e pausa). */
/** `freeShippingReadiness`: se um cupom de frete grátis tem frete para zerar (features/coupons/free-shipping-readiness.ts). */
export function CouponCreateForm({ freeShippingReadiness }: { freeShippingReadiness: FreeShippingReadiness }) {
  const router = useRouter();
  const [values, setValues] = useState<Values>(EMPTY);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [pending, start] = useTransition();
  const phase = useActionPhase(pending, message, message?.kind === "success");

  const field = (key: keyof Values, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="font-label text-label-md text-on-surface">{label}</span>
      <input
        aria-describedby={fieldErrors[key] ? `coupon-${key}-error` : undefined}
        aria-invalid={fieldErrors[key] ? true : undefined}
        className={input}
        data-testid={`coupon-form-${key}`}
        onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
        value={values[key]}
        {...props}
      />
      {fieldErrors[key] ? (
        <span className="font-body text-body-sm text-error" id={`coupon-${key}-error`}>
          {fieldErrors[key]}
        </span>
      ) : hint ? (
        <span className="font-body text-body-sm text-on-surface-variant">{hint}</span>
      ) : null}
    </label>
  );

  return (
    <form
      className="flex flex-col gap-4"
      data-testid="coupon-create-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const result = await createCouponAction(values);
          if (!result.ok) {
            setFieldErrors(result.fieldErrors ?? {});
            setMessage({ kind: "error", text: result.error });
            return;
          }
          setFieldErrors({});
          setMessage({ kind: "success", text: `Cupom ${values.code.trim().toUpperCase()} criado.` });
          setValues(EMPTY);
          router.refresh();
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {field("code", "Código", { required: true, maxLength: 30, autoCapitalize: "characters", spellCheck: false, placeholder: "VERAO10" }, "Letras, números, hífen ou sublinhado.")}
        <fieldset className="flex min-w-0 flex-col gap-1">
          <legend className="pb-1 font-label text-label-md text-on-surface">Tipo de desconto</legend>
          <div className="flex flex-wrap gap-2">
            {KIND_OPTIONS.map((option) => (
              <label
                className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-outline-variant/50 px-3 font-body text-body-md text-on-surface has-[:checked]:border-primary has-[:checked]:bg-primary/5"
                key={option.value}
              >
                <input
                  checked={values.kind === option.value}
                  data-testid={`coupon-form-kind-${option.value}`}
                  name="kind"
                  onChange={() => setValues((v) => ({ ...v, kind: option.value }))}
                  type="radio"
                  value={option.value}
                />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>
        {values.kind === "free_shipping" && freeShippingReadiness !== "ok" ? (
          <p className="rounded-lg border border-outline-variant/50 bg-surface-container px-3 py-2 font-body text-body-sm text-on-surface" data-testid="coupon-form-shipping-warning" role="status">
            {freeShippingReadiness === "disabled"
              ? "A loja não calcula frete no checkout hoje, então este cupom não terá frete para zerar e o comprador verá que ele não vale."
              : "O frete está ligado, mas todas as formas de entrega ativas custam R$ 0,00. Este cupom não terá frete para zerar e o comprador verá que ele não vale."}{" "}
            <Link className="font-label text-primary underline underline-offset-2" href="/painel/configuracoes/entrega">
              Configurar entrega
            </Link>
          </p>
        ) : null}
        {values.kind === "percent" ? field("percentOff", "Percentual (%)", { inputMode: "decimal", required: true, placeholder: "10" }) : null}
        {values.kind === "fixed" ? field("amountOff", "Valor do desconto (R$)", { inputMode: "decimal", required: true, placeholder: "15,00" }) : null}
        {field("minSubtotal", "Compra mínima em produtos (R$)", { inputMode: "decimal", placeholder: "0,00" }, "Vazio: sem mínimo.")}
        {field("usageLimit", "Limite total de usos", { inputMode: "numeric" }, "Vazio: sem limite.")}
        {field("perCustomerLimit", "Limite por cliente", { inputMode: "numeric" }, "Contado pelo e-mail do comprador.")}
        {field("startsLocal", "Começa em", { type: "datetime-local" }, "Horário de Brasília. Vazio: já vale.")}
        {field("endsLocal", "Termina em", { type: "datetime-local" }, "Vazio: sem data de fim.")}
      </div>
      <div>
        <button className={buttonClassName({ className: "w-fit" })} data-phase={phase} data-testid="coupon-form-save" disabled={pending} type="submit">
          <PhaseLabels pendingLabel="Criando…" phase={phase} phases={["ready", "working", "success", "failed"]} successLabel="Criado">
            Criar cupom
          </PhaseLabels>
        </button>
      </div>
      {message ? (
        <p
          className={`font-body text-body-sm ${message.kind === "error" ? "text-error" : "text-primary"}`}
          data-testid="coupon-form-message"
          role={message.kind === "error" ? "alert" : "status"}
        >
          {message.text}
        </p>
      ) : null}
    </form>
  );
}
