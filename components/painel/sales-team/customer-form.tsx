"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { saveCustomerAction } from "@/features/sales-team/sales-team-actions";

const input = "w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface";
const primary = "w-fit rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container disabled:opacity-60";

type Initial = { name: string; email: string; phone: string; document: string; notes: string };

export function CustomerForm({ customerId = null, initial }: { customerId?: string | null; initial?: Initial }) {
  const router = useRouter();
  const [values, setValues] = useState<Initial>(initial ?? { name: "", email: "", phone: "", document: "", notes: "" });
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [pending, start] = useTransition();
  const field = (key: keyof Initial, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="font-label text-label-md text-on-surface">{label}</span>
      <input className={input} data-testid={`customer-${key}`} onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))} value={values[key]} {...props} />
    </label>
  );
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="customer-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveCustomerAction({ customerId, ...values });
          if (!r.ok) {
            setMessage({ kind: "error", text: r.error });
            return;
          }
          setMessage({ kind: "success", text: customerId ? "Cliente atualizado." : "Cliente cadastrado." });
          if (!customerId) setValues({ name: "", email: "", phone: "", document: "", notes: "" });
          router.refresh();
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {field("name", "Nome", { required: true, maxLength: 200 })}
        {field("phone", "Telefone (com DDD)", { inputMode: "tel", placeholder: "(11) 98888-7777" })}
        {field("email", "E-mail", { type: "email", maxLength: 254 })}
        {field("document", "CPF ou CNPJ", { inputMode: "numeric" })}
      </div>
      {customerId ? (
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Observações</span>
          <textarea className={input} data-testid="customer-notes" maxLength={1000} onChange={(e) => setValues((v) => ({ ...v, notes: e.target.value }))} rows={3} value={values.notes} />
        </label>
      ) : null}
      <button className={primary} data-testid="customer-save" disabled={pending} type="submit">
        {customerId ? "Salvar alterações" : "Cadastrar cliente"}
      </button>
      {message ? (
        <p className={`font-body text-body-sm ${message.kind === "error" ? "text-error" : "text-primary"}`} data-testid="customer-message" role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
        </p>
      ) : null}
    </form>
  );
}
