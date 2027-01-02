"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";

import { CustomerPicker, type PickedCustomer } from "@/components/painel/sales-team/customer-picker";
import { finalizePosSaleAction, searchPosCatalogAction } from "@/features/pos/actions";
import {
  addToCart,
  cartTotalCents,
  changeCents,
  formatCents,
  lineKey,
  parseMoneyToCents,
  POS_MAX_QUANTITY,
  POS_PAYMENT_LABELS,
  POS_PAYMENT_METHODS,
  type PosCartLine,
  type PosCatalogItem,
  type PosPaymentMethod,
  type PosSaleResult,
} from "@/features/pos/schema";

const INPUT_CLASS =
  "w-full rounded-lg border border-outline-variant/50 bg-surface-container-lowest px-3 py-2 font-body text-body-md text-on-surface placeholder:text-on-surface-variant focus:border-primary/50 focus:outline-none";
const PRIMARY_BUTTON =
  "inline-flex items-center justify-center gap-2 rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY_BUTTON =
  "inline-flex items-center justify-center gap-1 rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-50";

function stockLabel(stock: number | null): string {
  if (stock === null) return "Estoque não controlado";
  return `Saldo: ${stock}`;
}

/** Agrupa as variantes do mesmo produto para o operador escolher a variação. */
function groupByProduct(items: PosCatalogItem[]) {
  const groups = new Map<string, { productName: string; items: PosCatalogItem[] }>();
  for (const item of items) {
    const group = groups.get(item.productId) ?? { productName: item.productName, items: [] };
    group.items.push(item);
    groups.set(item.productId, group);
  }
  return [...groups.entries()].map(([productId, group]) => ({ productId, ...group }));
}

function newSaleKey(): string {
  return crypto.randomUUID();
}

/** JON-194: vendedor e retirada em outra filial (opcionais no balcão). */
export interface PdvAttribution {
  salespeople: Array<{ id: string; name: string }>;
  branches: Array<{ id: string; name: string }>;
  currentBranchId: string;
  defaultSalespersonId: string | null;
}

export function PdvTerminal({ cashSessionId, attribution = null }: { cashSessionId: string; attribution?: PdvAttribution | null }) {
  const router = useRouter();
  const [customer, setCustomer] = useState<PickedCustomer>(null);
  const [salespersonId, setSalespersonId] = useState<string>(attribution?.defaultSalespersonId ?? "");
  const [pickupBranchId, setPickupBranchId] = useState<string>("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PosCatalogItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [lines, setLines] = useState<PosCartLine[]>([]);
  // JON-196: números de série digitados/lidos por linha (um por unidade).
  const [serials, setSerials] = useState<Record<string, string[]>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<PosPaymentMethod>("cash");
  const [receivedInput, setReceivedInput] = useState("");
  const [manualConfirmed, setManualConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSale, setLastSale] = useState<PosSaleResult | null>(null);
  const [isFinalizing, startFinalizing] = useTransition();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchRequestRef = useRef(0);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Uma chave por conteúdo de venda: repetir a finalização (clique duplo,
  // erro de rede) reenvia a mesma chave e o banco devolve a mesma venda.
  // Qualquer mudança nos itens ou no pagamento gera uma chave nova.
  const saleKeyRef = useRef<string>("");
  useEffect(() => {
    saleKeyRef.current = newSaleKey();
  }, [lines, paymentMethod, receivedInput, customer, salespersonId, pickupBranchId, serials]);

  const totalCents = useMemo(() => cartTotalCents(lines), [lines]);
  const receivedCents = parseMoneyToCents(receivedInput);
  const change = changeCents(totalCents, receivedCents);
  const groups = useMemo(() => groupByProduct(results), [results]);

  async function runSearch(term: string, options: { addExactMatch: boolean }) {
    const requestId = ++searchRequestRef.current;
    if (term.trim().length < 2) {
      setResults([]);
      setSearchMessage(null);
      return;
    }
    setSearching(true);
    const result = await searchPosCatalogAction({ query: term });
    if (requestId !== searchRequestRef.current) return;
    setSearching(false);
    if (result.status === "error") {
      setResults([]);
      setSearchMessage(result.message);
      return;
    }
    setResults(result.data);
    setSearchMessage(result.data.length === 0 ? "Nenhum produto encontrado." : null);
    // Leitor de código de barras: código exato + Enter adiciona 1 unidade.
    const exact = result.data.filter((item) => item.exactMatch);
    if (options.addExactMatch && exact.length === 1) {
      addItem(exact[0]!, 1);
      setQuery("");
      setResults([]);
    }
  }

  useEffect(() => {
    searchTimerRef.current = setTimeout(() => {
      searchTimerRef.current = null;
      void runSearch(query, { addExactMatch: false });
    }, 250);
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  function addItem(item: PosCatalogItem, quantity: number) {
    setError(null);
    setLastSale(null);
    setLines((current) => {
      const next = addToCart(
        current,
        {
          productId: item.productId,
          variantId: item.variantId,
          productName: item.productName,
          variantLabel: item.variantLabel,
          sku: item.sku,
          unitPriceCents: item.unitPriceCents,
          stockQuantity: item.stockQuantity,
          trackSerial: item.trackSerial === true,
        },
        quantity,
      );
      setNotice(next.warning ?? null);
      return next.lines;
    });
  }

  function setLineQuantity(key: string, quantity: number) {
    setError(null);
    setLines((current) =>
      current
        .map((line) => {
          if (lineKey(line) !== key) return line;
          const limit = Math.min(POS_MAX_QUANTITY, line.stockQuantity ?? POS_MAX_QUANTITY);
          return { ...line, quantity: Math.max(0, Math.min(quantity, limit)) };
        })
        .filter((line) => line.quantity > 0),
    );
  }

  function resetSale() {
    setLines([]);
    setSerials({});
    setReceivedInput("");
    setManualConfirmed(false);
    setPaymentMethod("cash");
    setCustomer(null);
    setPickupBranchId("");
    setError(null);
    setNotice(null);
    searchInputRef.current?.focus();
  }

  const serialsFor = (line: PosCartLine) => (serials[lineKey(line)] ?? []).slice(0, line.quantity).map((value) => value.trim());
  const serialsReady = lines.every((line) => !line.trackSerial || serialsFor(line).filter((value) => value.length >= 3).length === line.quantity);

  const paymentReady =
    serialsReady &&
    lines.length > 0 &&
    totalCents > 0 &&
    (paymentMethod === "cash" ? change !== null : manualConfirmed);

  function finalize() {
    if (!paymentReady || isFinalizing) return;
    setError(null);
    const payload = {
      cashSessionId,
      idempotencyKey: saleKeyRef.current,
      items: lines.map((line) => ({ productId: line.productId, variantId: line.variantId, quantity: line.quantity })),
      paymentMethod,
      receivedAmountCents: paymentMethod === "cash" ? receivedCents : null,
      expectedTotalCents: totalCents,
      customerId: customer?.id ?? null,
      salespersonId: salespersonId || null,
      pickupBranchId: pickupBranchId || null,
      serials: lines.filter((line) => line.trackSerial).map((line) => ({ productId: line.productId, variantId: line.variantId, serials: serialsFor(line) })),
    };
    startFinalizing(async () => {
      try {
        const result = await finalizePosSaleAction(payload);
        if (result.status === "error") {
          setError(result.message);
          return;
        }
        setLastSale(result.data);
        resetSale();
        router.refresh();
      } catch {
        // Sem resposta (rede/timeout): a venda pode ter sido gravada. A
        // mesma chave continua valendo — repetir devolve a mesma venda.
        setError("Sem resposta do servidor. Toque em Finalizar venda de novo: se a venda já foi gravada, ela não será duplicada.");
      }
    });
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(320px,420px)]">
      <section aria-labelledby="pdv-busca" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
        <h2 className="font-headline text-headline-sm text-on-surface" id="pdv-busca">
          Produtos
        </h2>
        <div className="flex flex-col gap-1.5">
          <label className="font-label text-label-md uppercase text-on-surface-variant" htmlFor="pdv-search">
            Buscar por nome, SKU ou código de barras
          </label>
          <input
            autoComplete="off"
            autoFocus
            className={INPUT_CLASS}
            id="pdv-search"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                // Leitor de código de barras digita e envia Enter de uma vez:
                // a busca com atraso não pode sobrescrever esta.
                if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
                searchTimerRef.current = null;
                void runSearch(query, { addExactMatch: true });
              }
            }}
            placeholder="Ex.: camiseta, CAM-PRETA-M ou 7891234567890"
            ref={searchInputRef}
            type="search"
            value={query}
          />
          <p className="font-body text-body-sm text-on-surface-variant" role="status">
            {searching ? "Buscando…" : searchMessage}
          </p>
        </div>

        {groups.length > 0 ? (
          <ul className="flex flex-col gap-3" aria-label="Resultados da busca">
            {groups.map((group) => (
              <li className="rounded-lg border border-outline-variant/30 p-3" key={group.productId}>
                <p className="font-label text-label-md text-on-surface">{group.productName}</p>
                <ul className="mt-2 flex flex-col divide-y divide-outline-variant/20">
                  {group.items.map((item) => {
                    const key = lineKey(item);
                    const unavailable = item.stockQuantity !== null && item.stockQuantity <= 0;
                    const quantityValue = quantities[key] ?? "1";
                    const name = item.variantLabel ? `${item.productName} — ${item.variantLabel}` : item.productName;
                    return (
                      <li className="flex flex-wrap items-center gap-3 py-2" key={key}>
                        <div className="min-w-0 flex-1">
                          <p className="font-body text-body-md text-on-surface">{item.variantLabel ?? "Produto único"}</p>
                          <p className="font-body text-body-sm text-on-surface-variant">
                            {formatCents(item.unitPriceCents)} · {stockLabel(item.stockQuantity)}
                            {item.sku ? ` · SKU ${item.sku}` : ""}
                          </p>
                        </div>
                        <label className="sr-only" htmlFor={`qty-${key}`}>
                          Quantidade de {name}
                        </label>
                        <input
                          className={`${INPUT_CLASS} w-20`}
                          disabled={unavailable}
                          id={`qty-${key}`}
                          inputMode="numeric"
                          max={item.stockQuantity ?? POS_MAX_QUANTITY}
                          min={1}
                          onChange={(e) => setQuantities((current) => ({ ...current, [key]: e.target.value }))}
                          type="number"
                          value={quantityValue}
                        />
                        <button
                          aria-label={`Adicionar ${name}`}
                          className={SECONDARY_BUTTON}
                          disabled={unavailable}
                          onClick={() => {
                            const quantity = Number.parseInt(quantityValue, 10);
                            if (!Number.isInteger(quantity) || quantity < 1) {
                              setNotice("Informe uma quantidade válida.");
                              return;
                            }
                            addItem(item, quantity);
                          }}
                          type="button"
                        >
                          <span aria-hidden="true" className="material-symbols-outlined text-base">
                            add_shopping_cart
                          </span>
                          {unavailable ? "Sem saldo" : "Adicionar"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section aria-labelledby="pdv-venda" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
        <h2 className="font-headline text-headline-sm text-on-surface" id="pdv-venda">
          Venda atual
        </h2>

        {lastSale ? (
          <div className="flex flex-col gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3" role="status">
            <p className="font-label text-label-md text-on-surface">
              Venda {lastSale.saleNumber} registrada{lastSale.replayed ? " (já estava gravada)" : ""}.
            </p>
            <p className="font-body text-body-sm text-on-surface">
              Total {formatCents(lastSale.totalCents)} · {POS_PAYMENT_LABELS[lastSale.paymentMethod]}
              {lastSale.paymentMethod === "cash" ? ` · Troco ${formatCents(lastSale.changeCents)}` : ""}
            </p>
            {lastSale.pickupCode ? (
              <p className="font-body text-body-sm text-on-surface" data-testid="pdv-pickup-code">
                Retirada em outra filial — código para o cliente: <strong className="font-mono tracking-widest">{lastSale.pickupCode}</strong>
                {lastSale.pickupStatus === "awaiting_transfer" ? " (aguardando transferência)" : " (pronto para retirar)"}
              </p>
            ) : null}
            <Link className="font-label text-label-md text-primary underline" href={`/painel/pdv/vendas/${lastSale.saleId}`}>
              Ver comprovante
            </Link>
          </div>
        ) : null}

        {lines.length === 0 ? (
          <p className="font-body text-body-md text-on-surface-variant">Nenhum item. Busque um produto para começar.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-outline-variant/20" aria-label="Itens da venda">
            {lines.map((line) => {
              const key = lineKey(line);
              const name = line.variantLabel ? `${line.productName} — ${line.variantLabel}` : line.productName;
              return (
                <li className="flex flex-col gap-2 py-3" key={key}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-body text-body-md text-on-surface">{name}</p>
                      <p className="font-body text-body-sm text-on-surface-variant">
                        {formatCents(line.unitPriceCents)} cada · {stockLabel(line.stockQuantity)}
                      </p>
                    </div>
                    <p className="font-label text-label-md text-on-surface">{formatCents(line.unitPriceCents * line.quantity)}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button aria-label={`Diminuir ${name}`} className={SECONDARY_BUTTON} onClick={() => setLineQuantity(key, line.quantity - 1)} type="button">
                      −
                    </button>
                    <span aria-label={`Quantidade de ${name} na venda`} className="min-w-8 text-center font-label text-label-md text-on-surface">
                      {line.quantity}
                    </span>
                    <button aria-label={`Aumentar ${name}`} className={SECONDARY_BUTTON} onClick={() => setLineQuantity(key, line.quantity + 1)} type="button">
                      +
                    </button>
                    <button aria-label={`Remover ${name}`} className={`${SECONDARY_BUTTON} ml-auto`} onClick={() => setLineQuantity(key, 0)} type="button">
                      <span aria-hidden="true" className="material-symbols-outlined text-base">
                        delete
                      </span>
                    </button>
                  </div>
                  {line.trackSerial ? (
                    <div className="flex flex-col gap-1.5" data-testid="pdv-serials">
                      <p className="font-label text-label-sm uppercase text-on-surface-variant">Número de série (um por unidade)</p>
                      {Array.from({ length: line.quantity }, (_, index) => (
                        <input
                          aria-label={`Número de série ${index + 1} de ${name}`}
                          autoComplete="off"
                          className={INPUT_CLASS}
                          data-testid="pdv-serial-input"
                          key={index}
                          maxLength={80}
                          onChange={(e) =>
                            setSerials((current) => {
                              const next = [...(current[key] ?? [])];
                              next[index] = e.target.value;
                              return { ...current, [key]: next };
                            })
                          }
                          onKeyDown={(e) => {
                            // Leitor de código: Enter não finaliza a venda, só confirma a leitura.
                            if (e.key === "Enter") e.preventDefault();
                          }}
                          placeholder="Leia ou digite o número de série"
                          value={serials[key]?.[index] ?? ""}
                        />
                      ))}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {notice ? (
          <p className="font-body text-body-sm text-amber-500" role="status">
            {notice}
          </p>
        ) : null}

        <div className="flex items-center justify-between border-t border-outline-variant/30 pt-3">
          <span className="font-label text-label-md uppercase text-on-surface-variant">Total</span>
          <span className="font-headline text-headline-sm text-on-surface" data-testid="pdv-total">
            {formatCents(totalCents)}
          </span>
        </div>

        {attribution ? (
          <details className="rounded-lg border border-outline-variant/30 p-3" data-testid="pdv-attribution">
            <summary className="cursor-pointer font-label text-label-md text-on-surface">
              Cliente, vendedor e retirada{customer || pickupBranchId ? " · preenchido" : " (opcional)"}
            </summary>
            <div className="mt-3 flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <span className="font-label text-label-md uppercase text-on-surface-variant">Cliente</span>
                <CustomerPicker onChange={setCustomer} testId="pdv-customer" value={customer} />
              </div>
              {attribution.salespeople.length > 0 ? (
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md uppercase text-on-surface-variant">Vendedor</span>
                  <select className={INPUT_CLASS} data-testid="pdv-salesperson" onChange={(e) => setSalespersonId(e.target.value)} value={salespersonId}>
                    <option value="">Sem vendedor</option>
                    {attribution.salespeople.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {attribution.branches.length > 1 ? (
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md uppercase text-on-surface-variant">Retirada</span>
                  <select className={INPUT_CLASS} data-testid="pdv-pickup-branch" onChange={(e) => setPickupBranchId(e.target.value)} value={pickupBranchId}>
                    <option value="">Cliente leva agora</option>
                    {attribution.branches
                      .filter((b) => b.id !== attribution.currentBranchId)
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          Retira em {b.name}
                        </option>
                      ))}
                  </select>
                  {pickupBranchId ? (
                    <span className="font-body text-body-sm text-on-surface-variant">
                      As peças ficam reservadas e a filial de retirada entrega com o código de 6 dígitos que aparece após a venda.
                    </span>
                  ) : null}
                </label>
              ) : null}
            </div>
          </details>
        ) : null}

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 font-label text-label-md uppercase text-on-surface-variant">Pagamento</legend>
          <div className="grid grid-cols-3 gap-2">
            {POS_PAYMENT_METHODS.map((method) => (
              <label
                className={`flex cursor-pointer items-center justify-center rounded-lg border px-2 py-2 font-label text-label-md ${
                  paymentMethod === method ? "border-primary bg-primary/10 text-on-surface" : "border-outline-variant/50 text-on-surface-variant"
                }`}
                key={method}
              >
                <input
                  checked={paymentMethod === method}
                  className="sr-only"
                  name="pdv-payment"
                  onChange={() => {
                    setPaymentMethod(method);
                    setManualConfirmed(false);
                    setError(null);
                  }}
                  type="radio"
                  value={method}
                />
                {POS_PAYMENT_LABELS[method]}
              </label>
            ))}
          </div>

          {paymentMethod === "cash" ? (
            <div className="flex flex-col gap-1.5">
              <label className="font-label text-label-md uppercase text-on-surface-variant" htmlFor="pdv-received">
                Valor recebido
              </label>
              <input
                className={INPUT_CLASS}
                id="pdv-received"
                inputMode="decimal"
                onChange={(e) => setReceivedInput(e.target.value)}
                placeholder="0,00"
                type="text"
                value={receivedInput}
              />
              <p className="font-body text-body-md text-on-surface" data-testid="pdv-change" role="status">
                {receivedInput.trim() === ""
                  ? "Informe o valor recebido para calcular o troco."
                  : receivedCents === null
                    ? "Valor recebido inválido."
                    : change === null
                      ? `Faltam ${formatCents(totalCents - receivedCents)}.`
                      : `Troco: ${formatCents(change)}`}
              </p>
            </div>
          ) : (
            <label className="flex items-start gap-2 font-body text-body-sm text-on-surface">
              <input checked={manualConfirmed} className="mt-1" onChange={(e) => setManualConfirmed(e.target.checked)} type="checkbox" />
              <span>
                Confirmo que recebi {formatCents(totalCents)} por {POS_PAYMENT_LABELS[paymentMethod]}. O VEXO registra este recebimento como
                informado manualmente pelo operador, sem confirmação automática da maquininha ou do banco.
              </span>
            </label>
          )}
        </fieldset>

        {error ? (
          <p className="font-body text-body-sm text-error" role="alert">
            {error}
          </p>
        ) : null}

        {!serialsReady ? (
          <p className="font-body text-body-sm text-on-surface-variant" data-testid="pdv-serials-missing" role="status">
            Informe o número de série de cada unidade rastreada para finalizar.
          </p>
        ) : null}
        <button className={PRIMARY_BUTTON} disabled={!paymentReady || isFinalizing} onClick={finalize} type="button">
          {isFinalizing ? "Finalizando…" : "Finalizar venda"}
        </button>
        {lines.length > 0 ? (
          <button className={SECONDARY_BUTTON} disabled={isFinalizing} onClick={resetSale} type="button">
            Cancelar venda
          </button>
        ) : null}
      </section>
    </div>
  );
}
