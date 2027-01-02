"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import { CustomerPicker, type PickedCustomer } from "@/components/painel/sales-team/customer-picker";
import { searchPosCatalogAction } from "@/features/pos/actions";
import { formatCents, parseMoneyToCents, type PosCatalogItem } from "@/features/pos/schema";
import { cancelQuoteAction, convertQuoteAction, saveQuoteAction } from "@/features/sales-team/sales-team-actions";

const input =
  "w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface-container-lowest px-3 py-2 font-body text-body-md text-on-surface placeholder:text-on-surface-variant focus:border-primary/50 focus:outline-none";
const primary = "w-fit rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container disabled:opacity-50";
const secondary = "w-fit rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:border-primary/50 disabled:opacity-50";

type Line = { productId: string; variantId: string | null; label: string; unitPriceCents: number; quantity: number };
const lineKey = (l: { productId: string; variantId: string | null }) => `${l.productId}:${l.variantId ?? ""}`;

function Message({ value }: { value: { kind: "error" | "success"; text: string } | null }) {
  if (!value) return null;
  return (
    <p className={`font-body text-body-sm ${value.kind === "error" ? "text-error" : "text-primary"}`} data-testid="quote-message" role={value.kind === "error" ? "alert" : "status"}>
      {value.text}
    </p>
  );
}

export function QuoteBuilder({
  branches,
  salespeople,
  defaultSalespersonId,
}: {
  branches: Array<{ id: string; name: string }>;
  salespeople: Array<{ id: string; name: string }>;
  defaultSalespersonId: string | null;
}) {
  const router = useRouter();
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [customer, setCustomer] = useState<PickedCustomer>(null);
  const [salespersonId, setSalespersonId] = useState(defaultSalespersonId ?? "");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PosCatalogItem[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [validDays, setValidDays] = useState("7");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [pending, start] = useTransition();
  const keyRef = useRef<string>(crypto.randomUUID());
  const requestRef = useRef(0);
  const total = lines.reduce((acc, l) => acc + l.unitPriceCents * l.quantity, 0);

  async function search(term: string) {
    setQuery(term);
    const id = ++requestRef.current;
    if (term.trim().length < 2) {
      setResults([]);
      return;
    }
    const r = await searchPosCatalogAction({ query: term });
    if (id !== requestRef.current) return;
    setResults(r.status === "success" ? r.data : []);
  }

  function add(item: PosCatalogItem) {
    keyRef.current = crypto.randomUUID();
    setLines((prev) => {
      const existing = prev.find((l) => lineKey(l) === lineKey(item));
      if (existing) return prev.map((l) => (l === existing ? { ...l, quantity: Math.min(999, l.quantity + 1) } : l));
      return [...prev, { productId: item.productId, variantId: item.variantId, label: item.variantLabel ? `${item.productName} — ${item.variantLabel}` : item.productName, unitPriceCents: item.unitPriceCents, quantity: 1 }];
    });
    setResults([]);
    setQuery("");
  }

  return (
    <div className="flex flex-col gap-4" data-testid="quote-builder">
      <div className="grid gap-3 sm:grid-cols-2">
        {branches.length > 1 ? (
          <label className="flex flex-col gap-1">
            <span className="font-label text-label-md text-on-surface">Filial</span>
            <select className={input} data-testid="quote-branch" onChange={(e) => setBranchId(e.target.value)} value={branchId}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Vendedor</span>
          <select className={input} data-testid="quote-salesperson" onChange={(e) => setSalespersonId(e.target.value)} value={salespersonId}>
            <option value="">Sem vendedor</option>
            {salespeople.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Validade (dias)</span>
          <input className={input} data-testid="quote-valid-days" inputMode="numeric" onChange={(e) => setValidDays(e.target.value)} value={validDays} />
        </label>
      </div>

      <div className="flex flex-col gap-1">
        <span className="font-label text-label-md text-on-surface">Cliente</span>
        <CustomerPicker onChange={setCustomer} testId="quote-customer" value={customer} />
      </div>

      <div className="flex flex-col gap-2">
        <span className="font-label text-label-md text-on-surface">Produtos</span>
        <input aria-label="Buscar produto" className={input} data-testid="quote-product-search" onChange={(e) => void search(e.target.value)} placeholder="Nome, SKU ou código de barras" type="search" value={query} />
        {results.length > 0 ? (
          <ul className="flex flex-col divide-y divide-outline-variant/20 rounded-lg border border-outline-variant/30">
            {results.map((item) => (
              <li key={lineKey(item)}>
                <button className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-surface-container-high" data-testid="quote-product-option" onClick={() => add(item)} type="button">
                  <span className="min-w-0 font-body text-body-md text-on-surface">
                    {item.productName}
                    {item.variantLabel ? ` — ${item.variantLabel}` : ""}
                  </span>
                  <span className="font-label text-label-md text-on-surface">{formatCents(item.unitPriceCents)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {lines.length > 0 ? (
          <ul className="flex flex-col divide-y divide-outline-variant/20" data-testid="quote-lines">
            {lines.map((l) => (
              <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={lineKey(l)}>
                <span className="min-w-0 font-body text-body-md text-on-surface">{l.label}</span>
                <span className="flex items-center gap-2">
                  <input
                    aria-label={`Quantidade de ${l.label}`}
                    className={`${input} w-20`}
                    inputMode="numeric"
                    onChange={(e) => {
                      keyRef.current = crypto.randomUUID();
                      const q = Number.parseInt(e.target.value, 10);
                      setLines((prev) => prev.map((x) => (x === l ? { ...x, quantity: Number.isFinite(q) ? Math.max(1, Math.min(999, q)) : 1 } : x)));
                    }}
                    value={l.quantity}
                  />
                  <span className="font-label text-label-md text-on-surface">{formatCents(l.unitPriceCents * l.quantity)}</span>
                  <button
                    className="font-label text-label-md text-error"
                    onClick={() => {
                      keyRef.current = crypto.randomUUID();
                      setLines((prev) => prev.filter((x) => x !== l));
                    }}
                    type="button"
                  >
                    Remover
                  </button>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="font-headline text-headline-sm text-on-surface" data-testid="quote-total">
          Total {formatCents(total)}
        </p>
      </div>

      <label className="flex flex-col gap-1">
        <span className="font-label text-label-md text-on-surface">Observação (aparece no orçamento)</span>
        <textarea className={input} maxLength={500} onChange={(e) => setNote(e.target.value)} rows={2} value={note} />
      </label>

      <button
        className={primary}
        data-testid="quote-save"
        disabled={pending || lines.length === 0 || !branchId}
        onClick={() =>
          start(async () => {
            const r = await saveQuoteAction({
              key: keyRef.current,
              branchId,
              customerId: customer?.id ?? null,
              salespersonId: salespersonId || null,
              items: lines.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity })),
              validDays: Number.parseInt(validDays, 10),
              note,
            });
            if (!r.ok) {
              // Recusado pelo servidor: nada foi gravado, a próxima tentativa usa chave nova.
              keyRef.current = crypto.randomUUID();
              setMessage({ kind: "error", text: r.error });
              return;
            }
            router.push(`/painel/pdv/orcamentos/${r.data.quoteId}`);
          })
        }
        type="button"
      >
        Salvar orçamento
      </button>
      <Message value={message} />
    </div>
  );
}

export function ConvertQuoteForm({
  quoteId,
  totalCents,
  sessions,
  branches,
  quoteBranchId,
}: {
  quoteId: string;
  totalCents: number;
  sessions: Array<{ id: string; label: string; branchId: string }>;
  branches: Array<{ id: string; name: string }>;
  quoteBranchId: string;
}) {
  const router = useRouter();
  const [sessionId, setSessionId] = useState(sessions.find((s) => s.branchId === quoteBranchId)?.id ?? sessions[0]?.id ?? "");
  const [method, setMethod] = useState<"cash" | "pix" | "card">("pix");
  const [received, setReceived] = useState("");
  const [pickupBranchId, setPickupBranchId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [result, setResult] = useState<{ saleId: string; saleNumber: string; pickupCode: string | null } | null>(null);
  const [pending, start] = useTransition();
  const receivedCents = parseMoneyToCents(received);
  const sessionBranch = sessions.find((s) => s.id === sessionId)?.branchId;

  if (result) {
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3" data-testid="quote-converted" role="status">
        <p className="font-label text-label-md text-on-surface">Venda {result.saleNumber} registrada a partir do orçamento.</p>
        {result.pickupCode ? <p className="font-body text-body-sm text-on-surface">Código de retirada para o cliente: <strong className="tracking-widest">{result.pickupCode}</strong></p> : null}
        <Link className="font-label text-label-md text-primary underline" href={`/painel/pdv/vendas/${result.saleId}`}>
          Ver comprovante
        </Link>
      </div>
    );
  }
  if (sessions.length === 0) {
    return (
      <p className="font-body text-body-md text-on-surface-variant" data-testid="quote-no-session">
        Abra um caixa no <Link className="text-primary underline" href="/painel/pdv">PDV</Link> para converter este orçamento em venda.
      </p>
    );
  }
  const ready = method === "cash" ? receivedCents !== null && receivedCents >= totalCents : confirmed;

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="quote-convert-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await convertQuoteAction({ quoteId, cashSessionId: sessionId, paymentMethod: method, receivedCents: method === "cash" ? receivedCents : null, pickupBranchId: pickupBranchId || null });
          if (!r.ok) {
            setMessage({ kind: "error", text: r.error });
            return;
          }
          setResult(r.data);
          router.refresh();
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Caixa</span>
          <select className={input} data-testid="quote-convert-session" onChange={(e) => setSessionId(e.target.value)} value={sessionId}>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Pagamento</span>
          <select
            className={input}
            data-testid="quote-convert-method"
            onChange={(e) => {
              setMethod(e.target.value as "cash" | "pix" | "card");
              setConfirmed(false);
            }}
            value={method}
          >
            <option value="pix">Pix</option>
            <option value="card">Cartão</option>
            <option value="cash">Dinheiro</option>
          </select>
        </label>
        {method === "cash" ? (
          <label className="flex flex-col gap-1">
            <span className="font-label text-label-md text-on-surface">Valor recebido</span>
            <input className={input} inputMode="decimal" onChange={(e) => setReceived(e.target.value)} placeholder="0,00" value={received} />
          </label>
        ) : null}
        {branches.length > 1 ? (
          <label className="flex flex-col gap-1">
            <span className="font-label text-label-md text-on-surface">Retirada</span>
            <select className={input} data-testid="quote-convert-pickup" onChange={(e) => setPickupBranchId(e.target.value)} value={pickupBranchId}>
              <option value="">Cliente leva agora</option>
              {branches
                .filter((b) => b.id !== sessionBranch)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    Retira em {b.name}
                  </option>
                ))}
            </select>
          </label>
        ) : null}
      </div>
      {method !== "cash" ? (
        <label className="flex items-start gap-2 font-body text-body-sm text-on-surface">
          <input checked={confirmed} className="mt-1" data-testid="quote-convert-confirm" onChange={(e) => setConfirmed(e.target.checked)} type="checkbox" />
          Confirmo que recebi {formatCents(totalCents)} por {method === "pix" ? "Pix" : "cartão"} (registro manual do operador).
        </label>
      ) : null}
      <button className={primary} data-testid="quote-convert" disabled={pending || !ready} type="submit">
        Converter em venda de {formatCents(totalCents)}
      </button>
      <Message value={message} />
    </form>
  );
}

export function CancelQuoteButton({ quoteId }: { quoteId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col gap-1 print:hidden">
      <button
        className={secondary}
        data-testid="quote-cancel"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await cancelQuoteAction({ quoteId });
            if (!r.ok) setError(r.error);
            else router.refresh();
          })
        }
        type="button"
      >
        Cancelar orçamento
      </button>
      {error ? <p className="font-body text-body-sm text-error" role="alert">{error}</p> : null}
    </div>
  );
}
