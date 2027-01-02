"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import {
  closePurchaseOrderAction,
  createPurchaseOrderAction,
  receivePurchaseAction,
  returnPurchaseAction,
  saveSupplierAction,
  searchPurchaseCatalogAction,
  type PurchaseCatalogItem,
} from "@/features/purchases/purchase-actions";
import type { PurchaseOrderItemView, SupplierView } from "@/features/purchases/purchase-data";
import { formatCents, parseMoneyToCents, parsePaymentTerms } from "@/features/purchases/purchase-schema";

const input = "rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface";
const primary = "rounded-lg bg-primary px-4 py-2.5 font-label text-label-md text-on-primary disabled:opacity-60";
const secondary = "rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface hover:border-primary/50";

function Message({ value }: { value: { kind: "error" | "success"; text: string } | null }) {
  if (!value) return null;
  return (
    <p className={`font-body text-body-sm ${value.kind === "error" ? "text-error" : "text-primary"}`} data-testid="purchase-message" role={value.kind === "error" ? "alert" : "status"}>
      {value.text}
    </p>
  );
}

function newKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Mesmo rateio do banco (maior resto), só para a prévia. */
function allocate(total: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const sum = weights.reduce((s, w) => s + w, 0);
  const exact = weights.map((w) => (sum === 0 ? total / weights.length : (total * w) / sum));
  const base = exact.map(Math.floor);
  let left = total - base.reduce((s, b) => s + b, 0);
  const order = exact.map((e, i) => ({ r: e - Math.floor(e), i })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    base[i]! += 1;
    left -= 1;
  }
  return base;
}

export function SupplierForm() {
  const router = useRouter();
  const [values, setValues] = useState({ name: "", document: "", email: "", phone: "" });
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      data-testid="supplier-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveSupplierAction(values);
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          setValues({ name: "", document: "", email: "", phone: "" });
          setMessage({ kind: "success", text: "Fornecedor salvo." });
          router.refresh();
        });
      }}
    >
      {(
        [
          ["name", "Nome", "Malharia Exemplo"],
          ["document", "CPF ou CNPJ (opcional)", "00.000.000/0000-00"],
          ["email", "E-mail (opcional)", "compras@fornecedor.com"],
          ["phone", "Telefone (opcional)", "(11) 99999-9999"],
        ] as const
      ).map(([key, label, placeholder]) => (
        <label className="flex flex-col gap-1" key={key}>
          <span className="font-label text-label-md text-on-surface">{label}</span>
          <input className={input} data-testid={`supplier-${key}`} onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))} placeholder={placeholder} value={values[key]} />
        </label>
      ))}
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Message value={message} />
        <button className={`${primary} w-fit`} data-testid="supplier-save" disabled={pending} type="submit">
          {pending ? "Salvando…" : "Salvar fornecedor"}
        </button>
      </div>
    </form>
  );
}

interface Line {
  key: string;
  item: PurchaseCatalogItem;
  quantity: string;
  unitCost: string;
}

export function PurchaseOrderForm({ suppliers, initialItem }: { suppliers: SupplierView[]; initialItem?: PurchaseCatalogItem | null }) {
  const router = useRouter();
  const active = suppliers.filter((s) => s.isActive);
  const [supplierId, setSupplierId] = useState(active[0]?.id ?? "");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PurchaseCatalogItem[]>([]);
  // JON-266 F — "Comprar" no estoque baixo abre a compra já com o item (quantidade 1 e custo médio, editáveis).
  const [lines, setLines] = useState<Line[]>(() =>
    initialItem
      ? [{ key: newKey(), item: initialItem, quantity: "1", unitCost: initialItem.averageCostCents !== null ? (initialItem.averageCostCents / 100).toFixed(2).replace(".", ",") : "" }]
      : [],
  );
  const [freight, setFreight] = useState("0,00");
  const [expectedAt, setExpectedAt] = useState("");
  const [terms, setTerms] = useState("30");
  const [notes, setNotes] = useState("");
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    // Resposta de uma busca antiga nunca sobrescreve a atual.
    let current = true;
    const handle = setTimeout(async () => {
      const r = await searchPurchaseCatalogAction(query);
      if (current && r.ok) setResults(r.data);
    }, 250);
    return () => {
      current = false;
      clearTimeout(handle);
    };
  }, [query]);

  const parsed = lines.map((l) => ({ quantity: Number.parseInt(l.quantity, 10), cost: parseMoneyToCents(l.unitCost) }));
  const freightCents = parseMoneyToCents(freight);
  const shares = useMemo(
    () => allocate(freightCents ?? 0, parsed.map((p) => (Number.isFinite(p.quantity) && p.cost !== null ? p.quantity * p.cost : 0))),
    [freightCents, parsed],
  );
  const goods = parsed.reduce((s, p) => s + (Number.isFinite(p.quantity) && p.cost !== null ? p.quantity * p.cost : 0), 0);

  return (
    <form
      className="flex flex-col gap-6"
      data-testid="purchase-order-form"
      onSubmit={(e) => {
        e.preventDefault();
        const termDays = parsePaymentTerms(terms);
        if (!supplierId) return setMessage({ kind: "error", text: "Escolha o fornecedor." });
        if (lines.length === 0) return setMessage({ kind: "error", text: "Adicione ao menos um item." });
        if (parsed.some((p) => !Number.isInteger(p.quantity) || p.quantity < 1 || p.cost === null)) return setMessage({ kind: "error", text: "Confira quantidade e custo de cada item." });
        if (freightCents === null) return setMessage({ kind: "error", text: "Frete inválido." });
        if (!termDays) return setMessage({ kind: "error", text: "Condição de pagamento inválida. Use dias separados por barra, ex.: 30/60/90." });
        start(async () => {
          const r = await createPurchaseOrderAction({
            supplierId,
            items: lines.map((l, i) => ({ productId: l.item.productId, variantId: l.item.variantId, quantity: parsed[i]!.quantity, unitCostCents: parsed[i]!.cost! })),
            freightCents,
            expectedAt: expectedAt || null,
            paymentTermsDays: termDays,
            notes,
          });
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          router.push(`/painel/compras/${r.data.id}`);
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Fornecedor</span>
          <select className={input} data-testid="purchase-supplier" onChange={(e) => setSupplierId(e.target.value)} value={supplierId}>
            {active.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Previsão de entrega</span>
          <input className={input} data-testid="purchase-expected" onChange={(e) => setExpectedAt(e.target.value)} type="date" value={expectedAt} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Pagamento (dias após receber)</span>
          <input className={input} data-testid="purchase-terms" onChange={(e) => setTerms(e.target.value)} placeholder="30/60/90" value={terms} />
        </label>
      </div>

      <div className="flex flex-col gap-2">
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Adicionar item</span>
          <input className={input} data-testid="purchase-search" onChange={(e) => setQuery(e.target.value)} placeholder="Buscar produto ou SKU" value={query} />
        </label>
        <ul className="flex max-h-56 flex-col divide-y divide-surface-container-highest overflow-auto rounded-lg border border-surface-container-highest" data-testid="purchase-results">
          {results.map((r) => {
            const already = lines.some((l) => l.item.productId === r.productId && l.item.variantId === r.variantId);
            return (
              <li className="flex items-center justify-between gap-2 p-2" key={`${r.productId}:${r.variantId ?? ""}`}>
                <span className="min-w-0">
                  <span className="block truncate font-label text-label-md text-on-surface">{r.label}</span>
                  <span className="font-body text-body-sm text-on-surface-variant">
                    {r.sku ? `${r.sku} · ` : ""}estoque {r.stockQuantity ?? "—"}
                    {r.averageCostCents !== null ? ` · custo médio ${formatCents(r.averageCostCents)}` : ""}
                  </span>
                </span>
                <button
                  className={secondary}
                  data-testid="purchase-add-item"
                  disabled={already}
                  onClick={() =>
                    setLines((ls) => [
                      ...ls,
                      { key: newKey(), item: r, quantity: "1", unitCost: r.averageCostCents !== null ? (r.averageCostCents / 100).toFixed(2).replace(".", ",") : "" },
                    ])
                  }
                  type="button"
                >
                  {already ? "Adicionado" : "Adicionar"}
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {lines.length > 0 ? (
        <div aria-label="Itens da compra" role="region" tabIndex={0} className="overflow-x-auto">
          <table className="w-full min-w-[560px] font-body text-body-sm" data-testid="purchase-lines">
            <thead>
              <tr className="text-left text-on-surface-variant">
                <th className="p-2">Item</th>
                <th className="p-2">Qtd.</th>
                <th className="p-2">Custo unit.</th>
                <th className="p-2">Frete rateado</th>
                <th className="p-2" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr className="border-t border-surface-container-highest" key={l.key}>
                  <td className="p-2 text-on-surface">{l.item.label}</td>
                  <td className="p-2">
                    <input
                      aria-label={`Quantidade de ${l.item.label}`}
                      className={`${input} w-20`}
                      data-testid="purchase-line-qty"
                      inputMode="numeric"
                      onChange={(e) => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, quantity: e.target.value } : x)))}
                      value={l.quantity}
                    />
                  </td>
                  <td className="p-2">
                    <input
                      aria-label={`Custo de ${l.item.label}`}
                      className={`${input} w-28`}
                      data-testid="purchase-line-cost"
                      inputMode="decimal"
                      onChange={(e) => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, unitCost: e.target.value } : x)))}
                      placeholder="0,00"
                      value={l.unitCost}
                    />
                  </td>
                  <td className="p-2 text-on-surface-variant" data-testid="purchase-line-freight">
                    {formatCents(shares[i] ?? 0)}
                  </td>
                  <td className="p-2">
                    <button className="font-label text-label-sm text-error" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} type="button">
                      Remover
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Frete total (rateado pelo valor dos itens)</span>
          <input className={input} data-testid="purchase-freight" inputMode="decimal" onChange={(e) => setFreight(e.target.value)} value={freight} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Observações</span>
          <input className={input} maxLength={1000} onChange={(e) => setNotes(e.target.value)} value={notes} />
        </label>
      </div>

      <p className="font-body text-body-md text-on-surface" data-testid="purchase-total">
        Mercadoria {formatCents(goods)} + frete {formatCents(freightCents ?? 0)} = <strong>{formatCents(goods + (freightCents ?? 0))}</strong>
      </p>
      <Message value={message} />
      <button className={`${primary} w-fit`} data-testid="purchase-create" disabled={pending} type="submit">
        {pending ? "Criando…" : "Criar pedido de compra"}
      </button>
    </form>
  );
}

export function ReceiveForm({ orderId, items }: { orderId: string; items: PurchaseOrderItemView[] }) {
  const router = useRouter();
  const open = items.filter((i) => i.quantityOrdered > i.quantityReceived);
  const initial = () => Object.fromEntries(open.map((i) => [i.id, { received: String(i.quantityOrdered - i.quantityReceived), rejected: "0", reason: "" }]));
  const [values, setValues] = useState<Record<string, { received: string; rejected: string; reason: string }>>(initial);
  // Depois de um recebimento a página recarrega os itens: o formulário volta
  // a sugerir o que ainda falta (ajuste de estado na renderização, sem efeito).
  const signature = open.map((i) => `${i.id}:${i.quantityReceived}`).join("|");
  const [seenSignature, setSeenSignature] = useState(signature);
  if (seenSignature !== signature) {
    setSeenSignature(signature);
    setValues(initial());
  }
  const [location, setLocation] = useState("Estoque central");
  // Uma chave por recebimento: reenviar (clique duplo, rede) não duplica.
  const [key, setKey] = useState(newKey);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [pending, start] = useTransition();
  if (open.length === 0) return null;

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="receive-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await receivePurchaseAction({
            orderId,
            idempotencyKey: key,
            location,
            lines: open.map((i) => ({
              itemId: i.id,
              received: Number.parseInt(values[i.id]?.received || "0", 10) || 0,
              rejected: Number.parseInt(values[i.id]?.rejected || "0", 10) || 0,
              reason: values[i.id]?.reason,
            })),
          });
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          setMessage({ kind: "success", text: r.data.pending === 0 ? "Recebimento registrado. Pedido completo." : `Recebimento registrado. Faltam ${r.data.pending} peça(s).` });
          setKey(newKey());
          router.refresh();
        });
      }}
    >
      <div aria-label="Itens do recebimento" role="region" tabIndex={0} className="overflow-x-auto">
        <table className="w-full min-w-[560px] font-body text-body-sm">
          <thead>
            <tr className="text-left text-on-surface-variant">
              <th className="p-2">Item</th>
              <th className="p-2">Falta</th>
              <th className="p-2">Chegou ok</th>
              <th className="p-2">Recusado</th>
              <th className="p-2">Motivo da recusa</th>
            </tr>
          </thead>
          <tbody>
            {open.map((i) => (
              <tr className="border-t border-surface-container-highest" data-testid="receive-line" key={i.id}>
                <td className="p-2 text-on-surface">{i.label}</td>
                <td className="p-2 text-on-surface">{i.quantityOrdered - i.quantityReceived}</td>
                {(["received", "rejected", "reason"] as const).map((field) => (
                  <td className="p-2" key={field}>
                    <input
                      aria-label={`${field === "received" ? "Recebido" : field === "rejected" ? "Recusado" : "Motivo"} de ${i.label}`}
                      className={`${input} ${field === "reason" ? "w-40" : "w-20"}`}
                      data-testid={`receive-${field}`}
                      inputMode={field === "reason" ? "text" : "numeric"}
                      onChange={(e) => setValues((v) => ({ ...v, [i.id]: { ...v[i.id]!, [field]: e.target.value } }))}
                      value={values[i.id]?.[field] ?? ""}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <label className="flex max-w-xs flex-col gap-1">
        <span className="font-label text-label-md text-on-surface">Local</span>
        <input className={input} data-testid="receive-location" maxLength={80} onChange={(e) => setLocation(e.target.value)} value={location} />
      </label>
      <Message value={message} />
      <button className={`${primary} w-fit`} data-testid="receive-submit" disabled={pending} type="submit">
        {pending ? "Registrando…" : "Registrar recebimento"}
      </button>
    </form>
  );
}

export function ReturnForm({ orderId, items }: { orderId: string; items: PurchaseOrderItemView[] }) {
  const router = useRouter();
  const returnable = items.filter((i) => i.quantityReceived > i.quantityReturned);
  const [itemId, setItemId] = useState(returnable[0]?.id ?? "");
  const [quantity, setQuantity] = useState("1");
  const [reason, setReason] = useState("");
  const [key, setKey] = useState(newKey);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [pending, start] = useTransition();
  if (returnable.length === 0) return null;
  return (
    <form
      className="flex flex-col gap-3 sm:flex-row sm:items-end"
      data-testid="return-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await returnPurchaseAction({ orderId, idempotencyKey: key, itemId, quantity: Number.parseInt(quantity, 10) || 0, reason });
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          setMessage({ kind: "success", text: "Devolução registrada: estoque e crédito com o fornecedor atualizados." });
          setKey(newKey());
          router.refresh();
        });
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="font-label text-label-md text-on-surface">Item</span>
        <select className={input} onChange={(e) => setItemId(e.target.value)} value={itemId}>
          {returnable.map((i) => (
            <option key={i.id} value={i.id}>
              {i.label} (até {i.quantityReceived - i.quantityReturned})
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-label text-label-md text-on-surface">Qtd.</span>
        <input className={`${input} w-20`} data-testid="return-quantity" inputMode="numeric" onChange={(e) => setQuantity(e.target.value)} value={quantity} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-label text-label-md text-on-surface">Motivo</span>
        <input className={input} maxLength={300} onChange={(e) => setReason(e.target.value)} value={reason} />
      </label>
      <button className={secondary} data-testid="return-submit" disabled={pending} type="submit">
        Devolver ao fornecedor
      </button>
      <Message value={message} />
    </form>
  );
}

export function ClosePurchaseOrder({ orderId, pending }: { orderId: string; pending: number }) {
  const router = useRouter();
  return (
    <ConfirmDialog
      confirmLabel="Encerrar pedido"
      description={`As ${pending} peça(s) que faltam deixam de ser esperadas. O que já foi recebido continua no estoque.`}
      onConfirm={async () => {
        const r = await closePurchaseOrderAction(orderId);
        return r.ok ? { status: "success" } : { status: "error", message: r.error };
      }}
      onConfirmed={() => router.refresh()}
      title="Encerrar pedido de compra"
      trigger={<span className={secondary}>Encerrar pedido</span>}
    />
  );
}
