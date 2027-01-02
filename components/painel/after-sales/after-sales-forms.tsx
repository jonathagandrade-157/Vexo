"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { inspectCaseAction, openCaseAction, receiveCaseAction, settleCaseAction } from "@/features/after-sales/after-sales-actions";
import type { AfterSalesCaseDetail, SaleForAfterSales } from "@/features/after-sales/after-sales-data";
import { describeDifference, differenceCents, METHOD_LABELS, newOperationKey } from "@/features/after-sales/after-sales-schema";
import { searchPosCatalogAction } from "@/features/pos/actions";
import { formatCents } from "@/features/pos/schema";

const input = "rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface";
const primary = "rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container disabled:opacity-60";
const secondary = "rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface hover:border-primary/50 disabled:opacity-60";

type Msg = { kind: "error" | "success"; text: string } | null;

function Message({ value }: { value: Msg }) {
  if (!value) return null;
  return (
    <p className={`font-body text-body-sm ${value.kind === "error" ? "text-error" : "text-primary"}`} data-testid="after-sales-message" role={value.kind === "error" ? "alert" : "status"}>
      {value.text}
    </p>
  );
}

/** Uma chave por tentativa: reenvio da mesma tentativa é idempotente; sucesso gera outra. */
function useOperationKey() {
  const ref = useRef<string | null>(null);
  return {
    get: () => (ref.current ??= newOperationKey()),
    reset: () => {
      ref.current = null;
    },
  };
}

function qty(value: string) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

interface NewLine {
  productId: string;
  variantId: string | null;
  label: string;
  unitPriceCents: number;
  stock: number | null;
  quantity: string;
}

export function OpenCaseForm({ sale }: { sale: SaleForAfterSales }) {
  const router = useRouter();
  const key = useOperationKey();
  const [kind, setKind] = useState<"exchange" | "return">("exchange");
  const [reason, setReason] = useState("");
  const [customer, setCustomer] = useState("");
  const [returning, setReturning] = useState<Record<string, string>>({});
  const [newLines, setNewLines] = useState<NewLine[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<NewLine[]>([]);
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (kind !== "exchange" || query.trim().length < 2) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      const r = await searchPosCatalogAction({ query });
      if (!current || r.status !== "success") return;
      setResults(
        r.data.map((i) => ({
          productId: i.productId,
          variantId: i.variantId,
          label: i.productName + (i.variantLabel ? ` · ${i.variantLabel}` : ""),
          unitPriceCents: i.unitPriceCents,
          stock: i.stockQuantity,
          quantity: "1",
        })),
      );
    }, 250);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [query, kind]);

  const returned = sale.items.map((i) => ({ unitPriceCents: i.unitPriceCents, quantity: qty(returning[i.saleItemId] ?? "0") }));
  const taken = kind === "exchange" ? newLines.map((l) => ({ unitPriceCents: l.unitPriceCents, quantity: qty(l.quantity) })) : [];
  const diff = differenceCents(returned, taken);

  return (
    <form
      className="flex flex-col gap-6"
      data-testid="case-open-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await openCaseAction(key.get(), {
            saleId: sale.saleId,
            kind,
            reason,
            customerName: customer,
            items: sale.items.map((i) => ({ saleItemId: i.saleItemId, quantity: qty(returning[i.saleItemId] ?? "0") })),
            newItems: newLines.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: qty(l.quantity) })),
          });
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          key.reset();
          router.push(`/painel/pdv/atendimento/${r.data.caseId}`);
        });
      }}
    >
      <fieldset className="flex flex-wrap gap-4">
        <legend className="mb-2 font-label text-label-md text-on-surface">Tipo de atendimento</legend>
        {(
          [
            ["exchange", "Troca (cliente leva outra peça)"],
            ["return", "Devolução (sem peça nova)"],
          ] as const
        ).map(([value, label]) => (
          <label className="flex items-center gap-2 font-body text-body-md" key={value}>
            <input checked={kind === value} data-testid={`case-kind-${value}`} name="kind" onChange={() => setKind(value)} type="radio" />
            {label}
          </label>
        ))}
      </fieldset>

      <section className="flex flex-col gap-2">
        <h2 className="font-headline text-title-lg text-on-surface">Peças que voltam</h2>
        <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest">
          {sale.items.map((i) => (
            <li className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between" key={i.saleItemId}>
              <span className="font-body text-body-sm">
                {i.label} · {formatCents(i.unitPriceCents)} · vendidas {i.quantity}
                {i.returnable < i.quantity ? ` · podem voltar ${i.returnable}` : ""}
              </span>
              <input
                aria-label={`Quantidade que volta de ${i.label}`}
                className={`${input} w-24`}
                data-testid={`case-return-${i.sku ?? i.saleItemId}`}
                disabled={i.returnable === 0}
                inputMode="numeric"
                max={i.returnable}
                min={0}
                onChange={(e) => setReturning((r) => ({ ...r, [i.saleItemId]: e.target.value }))}
                type="number"
                value={returning[i.saleItemId] ?? "0"}
              />
            </li>
          ))}
        </ul>
      </section>

      {kind === "exchange" ? (
        <section className="flex flex-col gap-2">
          <h2 className="font-headline text-title-lg text-on-surface">Peça que o cliente leva</h2>
          <input className={input} data-testid="case-new-search" onChange={(e) => setQuery(e.target.value)} placeholder="Buscar por nome, SKU ou código" value={query} />
          {query.trim().length >= 2 && results.length > 0 ? (
            <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="case-new-results">
              {results.map((r) => (
                <li className="flex items-center justify-between gap-2 p-2" key={`${r.productId}:${r.variantId ?? ""}`}>
                  <span className="font-body text-body-sm">
                    {r.label} · {formatCents(r.unitPriceCents)}
                    {r.stock !== null ? ` · estoque ${r.stock}` : ""}
                  </span>
                  <button
                    className={secondary}
                    data-testid="case-new-add"
                    onClick={() => {
                      setNewLines((lines) => (lines.some((l) => l.productId === r.productId && l.variantId === r.variantId) ? lines : [...lines, r]));
                      setQuery("");
                      setResults([]);
                    }}
                    type="button"
                  >
                    Adicionar
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {newLines.length > 0 ? (
            <ul className="flex flex-col gap-2" data-testid="case-new-lines">
              {newLines.map((l, index) => (
                <li className="flex items-center justify-between gap-2 font-body text-body-sm" key={`${l.productId}:${l.variantId ?? ""}`}>
                  <span>
                    {l.label} · {formatCents(l.unitPriceCents)}
                  </span>
                  <span className="flex items-center gap-2">
                    <input
                      aria-label={`Quantidade de ${l.label}`}
                      className={`${input} w-20`}
                      inputMode="numeric"
                      min={1}
                      onChange={(e) => setNewLines((lines) => lines.map((x, i) => (i === index ? { ...x, quantity: e.target.value } : x)))}
                      type="number"
                      value={l.quantity}
                    />
                    <button className="font-label text-label-md text-error" onClick={() => setNewLines((lines) => lines.filter((_, i) => i !== index))} type="button">
                      Remover
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Motivo</span>
          <input className={input} data-testid="case-reason" onChange={(e) => setReason(e.target.value)} placeholder="Tamanho não serviu" value={reason} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Cliente (opcional)</span>
          <input className={input} data-testid="case-customer" onChange={(e) => setCustomer(e.target.value)} value={customer} />
        </label>
      </div>

      <p className="font-label text-label-md text-on-surface" data-testid="case-difference-preview">
        {describeDifference(diff, formatCents)}
      </p>
      <Message value={message} />
      <button className={`${primary} w-fit`} data-testid="case-open" disabled={pending} type="submit">
        {pending ? "Abrindo…" : "Abrir atendimento"}
      </button>
    </form>
  );
}

export function SettleForm({ detail, canRefund, cashOpen }: { detail: AfterSalesCaseDetail; canRefund: boolean; cashOpen: boolean }) {
  const router = useRouter();
  const key = useOperationKey();
  const charge = detail.differenceCents > 0;
  const methods: Array<"cash" | "pix" | "card" | "store_credit"> = charge ? ["cash", "pix", "card"] : canRefund ? ["store_credit", "cash", "pix", "card"] : ["store_credit"];
  const [method, setMethod] = useState(methods[0]!);
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="settle-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await settleCaseAction(key.get(), detail.id, method);
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          key.reset();
          setMessage({ kind: "success", text: r.data.storeCreditCode ? `Vale ${r.data.storeCreditCode} emitido.` : "Financeiro acertado." });
          router.refresh();
        });
      }}
    >
      <p className="font-label text-label-md text-on-surface">{describeDifference(detail.differenceCents, formatCents)}</p>
      <label className="flex flex-col gap-1">
        <span className="font-label text-label-md text-on-surface">{charge ? "Forma de pagamento" : "Como devolver"}</span>
        <select className={input} data-testid="settle-method" onChange={(e) => setMethod(e.target.value as typeof method)} value={method}>
          {methods.map((m) => (
            <option key={m} value={m}>
              {m === "store_credit" ? "Vale-troca" : METHOD_LABELS[m]}
            </option>
          ))}
        </select>
      </label>
      {!charge && !canRefund ? <p className="font-body text-body-sm text-on-surface-variant">Devolver dinheiro exige gerente, administrador ou dono.</p> : null}
      {method === "cash" && !cashOpen ? <p className="font-body text-body-sm text-error">Abra o caixa para movimentar dinheiro.</p> : null}
      <Message value={message} />
      <button className={`${primary} w-fit`} data-testid="settle-submit" disabled={pending || (method === "cash" && !cashOpen)} type="submit">
        {pending ? "Registrando…" : charge ? "Receber diferença" : method === "store_credit" ? "Emitir vale" : "Registrar reembolso"}
      </button>
    </form>
  );
}

export function ReceiveItemsForm({ detail }: { detail: AfterSalesCaseDetail }) {
  const router = useRouter();
  const key = useOperationKey();
  const open = detail.items.filter((i) => i.received < i.quantity);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(open.map((i) => [i.id, String(i.quantity - i.received)])));
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  if (open.length === 0) return null;
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="receive-items-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await receiveCaseAction(key.get(), detail.id, open.map((i) => ({ caseItemId: i.id, quantity: qty(values[i.id] ?? "0") })));
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          key.reset();
          router.refresh();
        });
      }}
    >
      {open.map((i) => (
        <label className="flex items-center justify-between gap-2 font-body text-body-sm" key={i.id}>
          <span>
            {i.label} · faltam {i.quantity - i.received}
          </span>
          <input className={`${input} w-24`} data-testid="receive-item-qty" inputMode="numeric" onChange={(e) => setValues((v) => ({ ...v, [i.id]: e.target.value }))} type="number" value={values[i.id] ?? "0"} />
        </label>
      ))}
      <Message value={message} />
      <button className={`${primary} w-fit`} data-testid="receive-items-submit" disabled={pending} type="submit">
        {pending ? "Registrando…" : "Registrar recebimento"}
      </button>
    </form>
  );
}

export function InspectItemsForm({ detail, locations }: { detail: AfterSalesCaseDetail; locations: Array<{ id: string; name: string; isDefault: boolean }> }) {
  const router = useRouter();
  const key = useOperationKey();
  const toInspect = detail.items.filter((i) => i.received - i.apt - i.damaged > 0);
  const [location, setLocation] = useState<string>(locations.find((l) => l.isDefault)?.id ?? locations[0]?.id ?? "");
  const [values, setValues] = useState<Record<string, { apt: string; damaged: string; note: string }>>(() =>
    Object.fromEntries(toInspect.map((i) => [i.id, { apt: String(i.received - i.apt - i.damaged), damaged: "0", note: "" }])),
  );
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  if (toInspect.length === 0) return null;
  const set = (id: string, field: "apt" | "damaged" | "note", value: string) => setValues((v) => ({ ...v, [id]: { ...v[id]!, [field]: value } }));
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="inspect-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await inspectCaseAction(
            key.get(),
            detail.id,
            location || null,
            toInspect.map((i) => ({ caseItemId: i.id, apt: qty(values[i.id]!.apt), damaged: qty(values[i.id]!.damaged), note: values[i.id]!.note })),
          );
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          key.reset();
          setMessage({ kind: "success", text: `${r.data.restocked} peça(s) de volta ao estoque; ${r.data.damaged} avariada(s) fora da venda.` });
          router.refresh();
        });
      }}
    >
      {locations.length > 0 ? (
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Peças aptas voltam para</span>
          <select className={input} data-testid="inspect-location" onChange={(e) => setLocation(e.target.value)} value={location}>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {toInspect.map((i) => (
        <fieldset className="grid gap-2 rounded-lg border border-surface-container-highest p-3 sm:grid-cols-[1fr_96px_96px_1fr]" data-testid="inspect-item" key={i.id}>
          <legend className="px-1 font-body text-body-sm">
            {i.label} · recebidas {i.received - i.apt - i.damaged}
          </legend>
          <span className="hidden sm:block" />
          <label className="flex flex-col gap-1 font-label text-label-sm">
            Aptas
            <input className={input} data-testid="inspect-apt" inputMode="numeric" onChange={(e) => set(i.id, "apt", e.target.value)} type="number" value={values[i.id]!.apt} />
          </label>
          <label className="flex flex-col gap-1 font-label text-label-sm">
            Avariadas
            <input className={input} data-testid="inspect-damaged" inputMode="numeric" onChange={(e) => set(i.id, "damaged", e.target.value)} type="number" value={values[i.id]!.damaged} />
          </label>
          <label className="flex flex-col gap-1 font-label text-label-sm">
            Avaria (obrigatório se houver)
            <input className={input} data-testid="inspect-note" onChange={(e) => set(i.id, "note", e.target.value)} placeholder="Costura rasgada" value={values[i.id]!.note} />
          </label>
        </fieldset>
      ))}
      <Message value={message} />
      <button className={`${primary} w-fit`} data-testid="inspect-submit" disabled={pending} type="submit">
        {pending ? "Registrando…" : "Registrar inspeção"}
      </button>
    </form>
  );
}
