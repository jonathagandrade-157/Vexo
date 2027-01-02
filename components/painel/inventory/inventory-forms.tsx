"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import {
  closeReservationAction,
  recordCountAction,
  reserveAction,
  reviewCountAction,
  saveLocationAction,
  startCountAction,
  submitCountAction,
  transferAction,
  writeOffAction,
} from "@/features/inventory/inventory-actions";
import type { InventoryItemState, StockLocationView } from "@/features/inventory/inventory-data";

const input = "rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface";
const primary = "rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container disabled:opacity-60";
const secondary = "rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface hover:border-primary/50 disabled:opacity-60";

type Msg = { kind: "error" | "success"; text: string } | null;

function Message({ value, testId = "inventory-message" }: { value: Msg; testId?: string }) {
  if (!value) return null;
  return (
    <p className={`font-body text-body-sm ${value.kind === "error" ? "text-error" : "text-primary"}`} data-testid={testId} role={value.kind === "error" ? "alert" : "status"}>
      {value.text}
    </p>
  );
}

function newKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Uma chave por tentativa: reenvio da mesma tentativa é idempotente; sucesso gera outra. */
function useOperationKey() {
  const ref = useRef<string | null>(null);
  return {
    get: () => (ref.current ??= newKey()),
    reset: () => {
      ref.current = null;
    },
  };
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="font-label text-label-md text-on-surface">{label}</span>
      {children}
    </label>
  );
}

export function LocationForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="flex flex-col gap-2 sm:flex-row sm:items-end"
      data-testid="location-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveLocationAction(name);
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          setName("");
          setMessage({ kind: "success", text: "Depósito criado." });
          router.refresh();
        });
      }}
    >
      <Field label="Novo depósito">
        <input className={input} data-testid="location-name" onChange={(e) => setName(e.target.value)} placeholder="Loja centro" value={name} />
      </Field>
      <button className={`${secondary} w-fit`} data-testid="location-save" disabled={pending} type="submit">
        {pending ? "Salvando…" : "Criar depósito"}
      </button>
      <Message value={message} />
    </form>
  );
}

export function StartCountForm({ locations }: { locations: StockLocationView[] }) {
  const router = useRouter();
  const active = locations.filter((l) => l.isActive);
  const [locationId, setLocationId] = useState(active[0]?.id ?? "");
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="flex flex-col gap-2 sm:flex-row sm:items-end"
      data-testid="count-start-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await startCountAction(locationId);
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          router.push(`/painel/estoque/contagem/${r.data.countId}`);
        });
      }}
    >
      <Field label="Contar o depósito">
        <select className={input} data-testid="count-location" onChange={(e) => setLocationId(e.target.value)} value={locationId}>
          {active.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </Field>
      <button className={`${primary} w-fit`} data-testid="count-start" disabled={pending || !locationId} type="submit">
        {pending ? "Abrindo…" : "Iniciar contagem"}
      </button>
      <Message value={message} />
    </form>
  );
}

interface ItemProps {
  productId: string;
  variantId: string | null;
  state: InventoryItemState;
  locations: StockLocationView[];
}

export function ReserveForm({ productId, variantId, state }: Omit<ItemProps, "locations">) {
  const router = useRouter();
  const key = useOperationKey();
  const [values, setValues] = useState({ quantity: "1", reason: "", reference: "" });
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="grid gap-3 sm:grid-cols-3"
      data-testid="reserve-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await reserveAction(key.get(), { productId, variantId, quantity: values.quantity, reason: values.reason, reference: values.reference });
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          key.reset();
          setValues({ quantity: "1", reason: "", reference: "" });
          setMessage({ kind: "success", text: r.data.duplicate ? "Esta reserva já tinha sido registrada." : "Reserva registrada: as peças saíram da venda." });
          router.refresh();
        });
      }}
    >
      <Field label={`Quantidade (disponível: ${state.available})`}>
        <input className={input} data-testid="reserve-quantity" inputMode="numeric" onChange={(e) => setValues((v) => ({ ...v, quantity: e.target.value }))} value={values.quantity} />
      </Field>
      <Field label="Motivo">
        <input className={input} data-testid="reserve-reason" onChange={(e) => setValues((v) => ({ ...v, reason: e.target.value }))} placeholder="Separado para cliente" value={values.reason} />
      </Field>
      <Field label="Referência (opcional)">
        <input className={input} data-testid="reserve-reference" onChange={(e) => setValues((v) => ({ ...v, reference: e.target.value }))} placeholder="Pedido 123" value={values.reference} />
      </Field>
      <div className="flex flex-col gap-2 sm:col-span-3">
        <Message value={message} />
        <button className={`${primary} w-fit`} data-testid="reserve-save" disabled={pending} type="submit">
          {pending ? "Reservando…" : "Reservar"}
        </button>
      </div>
    </form>
  );
}

export function ReservationActions({ reservationId }: { reservationId: string }) {
  const router = useRouter();
  const key = useOperationKey();
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const act = (action: "release" | "consume") =>
    start(async () => {
      const r = await closeReservationAction(key.get(), reservationId, action);
      if (!r.ok) return setMessage({ kind: "error", text: r.error });
      key.reset();
      router.refresh();
    });
  return (
    <span className="flex flex-wrap items-center gap-2">
      <button className={secondary} data-testid="reservation-release" disabled={pending} onClick={() => act("release")} type="button">
        Liberar
      </button>
      <button className={secondary} data-testid="reservation-consume" disabled={pending} onClick={() => act("consume")} type="button">
        Peça saiu
      </button>
      <Message value={message} />
    </span>
  );
}

export function WriteOffForm({ productId, variantId, state }: Omit<ItemProps, "locations">) {
  const router = useRouter();
  const key = useOperationKey();
  const withStock = state.locations.filter((l) => l.quantity > 0);
  const [values, setValues] = useState({ kind: "damage" as "loss" | "damage", locationId: withStock[0]?.location_id ?? "", quantity: "1", note: "" });
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      data-testid="writeoff-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await writeOffAction(key.get(), { productId, variantId, ...values });
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          key.reset();
          setValues((v) => ({ ...v, quantity: "1", note: "" }));
          setMessage({ kind: "success", text: r.data.duplicate ? "Esta baixa já tinha sido registrada." : "Baixa registrada no depósito e na venda." });
          router.refresh();
        });
      }}
    >
      <Field label="Tipo">
        <select className={input} data-testid="writeoff-kind" onChange={(e) => setValues((v) => ({ ...v, kind: e.target.value as "loss" | "damage" }))} value={values.kind}>
          <option value="damage">Avaria</option>
          <option value="loss">Perda</option>
        </select>
      </Field>
      <Field label="Depósito">
        <select className={input} data-testid="writeoff-location" onChange={(e) => setValues((v) => ({ ...v, locationId: e.target.value }))} value={values.locationId}>
          {withStock.map((l) => (
            <option key={l.location_id} value={l.location_id}>
              {l.name} ({l.quantity})
            </option>
          ))}
        </select>
      </Field>
      <Field label="Quantidade">
        <input className={input} data-testid="writeoff-quantity" inputMode="numeric" onChange={(e) => setValues((v) => ({ ...v, quantity: e.target.value }))} value={values.quantity} />
      </Field>
      <Field label="O que aconteceu">
        <input className={input} data-testid="writeoff-note" onChange={(e) => setValues((v) => ({ ...v, note: e.target.value }))} placeholder="Caixa amassada na entrega" value={values.note} />
      </Field>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Message value={message} />
        <button className={`${primary} w-fit`} data-testid="writeoff-save" disabled={pending || withStock.length === 0} type="submit">
          {pending ? "Registrando…" : "Registrar baixa"}
        </button>
      </div>
    </form>
  );
}

export function TransferForm({ productId, variantId, state, locations }: ItemProps) {
  const router = useRouter();
  const key = useOperationKey();
  const active = locations.filter((l) => l.isActive);
  const withStock = state.locations.filter((l) => l.quantity > 0);
  const firstFrom = withStock[0]?.location_id ?? "";
  const [values, setValues] = useState({ from: firstFrom, to: active.find((l) => l.id !== firstFrom)?.id ?? "", quantity: "1", note: "" });
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  if (active.length < 2) {
    return <p className="font-body text-body-sm text-on-surface-variant">Crie um segundo depósito na tela de estoque para transferir.</p>;
  }
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      data-testid="transfer-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await transferAction(key.get(), { productId, variantId, ...values });
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          key.reset();
          setValues((v) => ({ ...v, quantity: "1", note: "" }));
          setMessage({ kind: "success", text: r.data.duplicate ? "Esta transferência já tinha sido registrada." : "Transferência registrada. O total não mudou." });
          router.refresh();
        });
      }}
    >
      <Field label="De">
        <select className={input} data-testid="transfer-from" onChange={(e) => setValues((v) => ({ ...v, from: e.target.value }))} value={values.from}>
          {withStock.map((l) => (
            <option key={l.location_id} value={l.location_id}>
              {l.name} ({l.quantity})
            </option>
          ))}
        </select>
      </Field>
      <Field label="Para">
        <select className={input} data-testid="transfer-to" onChange={(e) => setValues((v) => ({ ...v, to: e.target.value }))} value={values.to}>
          {active.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Quantidade">
        <input className={input} data-testid="transfer-quantity" inputMode="numeric" onChange={(e) => setValues((v) => ({ ...v, quantity: e.target.value }))} value={values.quantity} />
      </Field>
      <Field label="Observação (opcional)">
        <input className={input} data-testid="transfer-note" onChange={(e) => setValues((v) => ({ ...v, note: e.target.value }))} placeholder="Reposição da loja" value={values.note} />
      </Field>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Message value={message} />
        <button className={`${primary} w-fit`} data-testid="transfer-save" disabled={pending || withStock.length === 0} type="submit">
          {pending ? "Transferindo…" : "Transferir"}
        </button>
      </div>
    </form>
  );
}

/** Leitor de código de barras (USB/Bluetooth digita o código e Enter) ou digitação no celular. */
export function CountScanner({ countId }: { countId: string }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const field = useRef<HTMLInputElement>(null);
  return (
    <form
      className="grid gap-3 sm:grid-cols-[1fr_120px_auto] sm:items-end"
      data-testid="count-scan-form"
      onSubmit={(e) => {
        e.preventDefault();
        const value = code.trim();
        if (!value) return;
        start(async () => {
          const r = await recordCountAction(countId, { code: value, quantity: Number(quantity) || 1, mode: "add" });
          setCode("");
          setQuantity("1");
          field.current?.focus();
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          setMessage({ kind: "success", text: `${r.data.label}: ${r.data.counted} contada(s).` });
          router.refresh();
        });
      }}
    >
      <Field label="Código de barras ou SKU">
        <input
          autoComplete="off"
          autoFocus
          className={input}
          data-testid="count-code"
          enterKeyHint="send"
          onChange={(e) => setCode(e.target.value)}
          placeholder="Aponte o leitor ou digite"
          ref={field}
          value={code}
        />
      </Field>
      <Field label="Quantidade">
        <input className={input} data-testid="count-quantity" inputMode="numeric" onChange={(e) => setQuantity(e.target.value)} value={quantity} />
      </Field>
      <button className={`${primary} w-fit`} data-testid="count-add" disabled={pending} type="submit">
        Somar
      </button>
      <div className="sm:col-span-3">
        <Message testId="count-message" value={message} />
      </div>
    </form>
  );
}

export function SubmitCount({ countId }: { countId: string }) {
  const router = useRouter();
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col gap-2">
      <button
        className={`${primary} w-fit`}
        data-testid="count-submit"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await submitCountAction(countId);
            if (!r.ok) return setMessage({ kind: "error", text: r.error });
            router.refresh();
          })
        }
        type="button"
      >
        {pending ? "Enviando…" : "Encerrar e enviar para revisão"}
      </button>
      <Message value={message} />
    </div>
  );
}

export function ReviewCount({ countId }: { countId: string }) {
  const router = useRouter();
  const key = useOperationKey();
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const review = (approve: boolean) =>
    start(async () => {
      const r = await reviewCountAction(key.get(), countId, approve);
      if (!r.ok) return setMessage({ kind: "error", text: r.error });
      key.reset();
      router.refresh();
    });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <button className={primary} data-testid="count-approve" disabled={pending} onClick={() => review(true)} type="button">
          Aprovar e ajustar o estoque
        </button>
        <button className={secondary} data-testid="count-reject" disabled={pending} onClick={() => review(false)} type="button">
          Recusar (não muda nada)
        </button>
      </div>
      <Message value={message} />
    </div>
  );
}
