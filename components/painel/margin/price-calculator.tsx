"use client";

import Link from "next/link";
import { useId, useMemo, useState, useSyncExternalStore, useTransition } from "react";

import { AnimatedMoney } from "@/components/ui/animated-number";
import { buttonClassName } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatCents } from "@/features/finance/finance-schema";
import { searchCalculatorProductsAction } from "@/features/margin/calculator-actions";
import type { CalculatorProduct } from "@/features/margin/calculator-data";
import { formatBps, parsePercentToBps, type MarginChannel } from "@/features/margin/margin-schema";
import {
  bandNotice,
  compareChannels,
  computeBreakdown,
  marginLevel,
  priceForMargin,
  type Breakdown,
  type ChannelConfig,
  type PriceResult,
  type RoundingMode,
} from "@/features/margin/price-calculator";
import {
  bpsToInput,
  centsToInput,
  deleteQuote,
  isChannelIncomplete,
  loadMinimumBps,
  loadQuotes,
  minimumStorageKey,
  parseChannel,
  parseCosts,
  parseMoneyField,
  quotesStorageKey,
  referenceBands,
  saveMinimumBps,
  saveQuote,
  type BandInput,
  type ChannelInput,
  type CostsInput,
  type SavedQuote,
} from "@/features/margin/price-calculator-model";

const inputClass = "field-focus w-full min-w-0 rounded-field border border-line bg-field px-3 py-2.5 font-body text-body-sm tabular-nums text-fg transition-colors focus:outline-none aria-[invalid=true]:border-critical";
const cardClass = "flex flex-col gap-4 rounded-panel border border-line bg-panel p-5";

const CHANGE_EVENT = "os:calc:mudou";

function subscribeStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

/** Leitura do armazenamento do navegador sem `setState` em efeito: no servidor e na hidratação vale `null` (padrões). */
function useStoredText(key: string): string | null {
  return useSyncExternalStore(
    subscribeStorage,
    () => {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    () => null,
  );
}

const fromRaw = (raw: string | null) => ({ getItem: () => raw });
const announce = () => window.dispatchEvent(new Event(CHANGE_EVENT));

function Field({
  label,
  value,
  onChange,
  testId,
  hint,
  invalid,
  suffix,
  inputMode = "decimal",
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  testId: string;
  hint?: string;
  invalid?: boolean;
  suffix?: string;
  inputMode?: "decimal" | "text";
  placeholder?: string;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label className="font-label text-label-md text-fg-muted" htmlFor={id}>
        {label}
        {suffix ? <span className="text-fg-muted"> ({suffix})</span> : null}
      </label>
      <input
        aria-describedby={hint ? `${id}-hint` : undefined}
        aria-invalid={invalid ? true : undefined}
        autoComplete="off"
        className={inputClass}
        data-testid={testId}
        id={id}
        inputMode={inputMode}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        type="text"
        value={value}
      />
      {hint ? (
        <p className="font-body text-body-sm text-fg-muted" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function SegButton({ active, onClick, children, testId }: { active: boolean; onClick: () => void; children: React.ReactNode; testId: string }) {
  return (
    <button
      aria-pressed={active}
      className={`min-h-11 rounded-full border px-4 py-2 font-label text-label-md transition-colors ${active ? "border-transparent bg-nav-active-bg text-nav-active-fg" : "border-line text-fg hover:bg-raised"}`}
      data-testid={testId}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

const LEVEL_LABEL = { loss: "Prejuízo", low: "Abaixo do seu mínimo", good: "Dentro da sua meta" } as const;
const LEVEL_TONE = { loss: "critical", low: "warning", good: "success" } as const;
const IMPOSSIBLE = "Com essas taxas, essa margem não é possível. Diminua a margem ou as taxas.";

export interface PriceCalculatorProps {
  tenantId: string;
  channels: ChannelInput[];
  initialProduct: CalculatorProduct | null;
  marginHref: string;
}

function marginText(bps: number | null): string {
  return bps === null ? "—" : formatBps(bps);
}

export function PriceCalculator({ tenantId, channels: initialChannels, initialProduct, marginHref }: PriceCalculatorProps) {
  const [productLabel, setProductLabel] = useState(initialProduct?.label ?? "");
  const [costFromProduct, setCostFromProduct] = useState(initialProduct?.averageCostCents != null);
  const [costs, setCosts] = useState<CostsInput>({
    cost: initialProduct?.averageCostCents != null ? centsToInput(initialProduct.averageCostCents) : "",
    packaging: "",
    other: "",
    tax: "",
    ads: "",
  });
  const [mode, setMode] = useState<"price" | "margin">(initialProduct?.priceCents != null ? "price" : "margin");
  const [price, setPrice] = useState(initialProduct?.priceCents != null ? centsToInput(initialProduct.priceCents) : "");
  const [margin, setMargin] = useState("20");
  const [rounding, setRounding] = useState<RoundingMode>("none");
  const [channels, setChannels] = useState(initialChannels);
  const [selected, setSelected] = useState<MarginChannel>(initialChannels.find((c) => c.key === "mercadolivre")?.key ?? initialChannels[0]!.key);
  const quotesRaw = useStoredText(quotesStorageKey(tenantId));
  const minimumRaw = useStoredText(minimumStorageKey(tenantId));
  const quotes = useMemo<SavedQuote[]>(() => loadQuotes(fromRaw(quotesRaw), tenantId), [quotesRaw, tenantId]);
  const [minimumEdit, setMinimumEdit] = useState<string | null>(null);
  const minimum = minimumEdit ?? bpsToInput(loadMinimumBps({ getItem: () => minimumRaw }, tenantId));
  const [savedNote, setSavedNote] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CalculatorProduct[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, startSearch] = useTransition();

  const setCost = (field: keyof CostsInput, value: string) => {
    if (field === "cost") setCostFromProduct(false);
    setCosts((current) => ({ ...current, [field]: value }));
  };

  const updateChannel = (key: MarginChannel, patch: Partial<ChannelInput>) =>
    setChannels((current) => current.map((channel) => (channel.key === key ? { ...channel, ...patch } : channel)));

  const updateBand = (key: MarginChannel, index: number, patch: Partial<BandInput>) =>
    setChannels((current) =>
      current.map((channel) => (channel.key === key ? { ...channel, bands: channel.bands.map((band, i) => (i === index ? { ...band, ...patch } : band)) } : channel)),
    );

  const minimumBps = parsePercentToBps(minimum) ?? 1000;
  const parsedCosts = useMemo(() => parseCosts(costs), [costs]);
  const parsedChannels = useMemo(() => channels.map((channel) => ({ input: channel, parsed: parseChannel(channel), incomplete: isChannelIncomplete(channel) })), [channels]);
  const active = parsedChannels.find((entry) => entry.input.key === selected) ?? parsedChannels[0]!;

  const priceCents = parseMoneyField(price);
  const marginBps = parsePercentToBps(margin);
  const inputsValid = parsedCosts.ok && priceCents !== null && marginBps !== null && parsedChannels.every((entry) => entry.parsed.ok);

  const calcMode = useMemo(
    () => (mode === "price" ? ({ kind: "price", priceCents: priceCents ?? 0 } as const) : ({ kind: "margin", marginBps: marginBps ?? 0, rounding } as const)),
    [mode, priceCents, marginBps, rounding],
  );

  const result: PriceResult | null = useMemo(() => {
    if (!parsedCosts.ok || !active.parsed.ok) return null;
    const config = active.parsed.value;
    if (calcMode.kind === "price") {
      if (!calcMode.priceCents || calcMode.priceCents <= 0) return null;
      return { ok: true, priceCents: calcMode.priceCents, breakdown: computeBreakdown(calcMode.priceCents, parsedCosts.value, config.params, config.bands) };
    }
    return priceForMargin(parsedCosts.value, config.params, calcMode.marginBps, { bands: config.bands, rounding: calcMode.rounding });
  }, [parsedCosts, active, calcMode]);

  const comparison = useMemo(() => {
    if (!parsedCosts.ok) return [];
    const ready: ChannelConfig[] = parsedChannels.flatMap((entry) => (entry.parsed.ok && !entry.incomplete ? [entry.parsed.value] : []));
    const byKey = new Map(compareChannels(parsedCosts.value, ready, calcMode.kind === "price" && !calcMode.priceCents ? { kind: "price", priceCents: 0 } : calcMode).map((row) => [row.key, row]));
    return parsedChannels.map((entry) => ({ entry, row: byKey.get(entry.input.key) ?? null }));
  }, [parsedChannels, parsedCosts, calcMode]);

  const breakdown: Breakdown | null = result?.ok ? result.breakdown : null;
  const level = breakdown ? marginLevel(breakdown, minimumBps) : null;
  const notice = useMemo(() => {
    if (!breakdown || !parsedCosts.ok || !active.parsed.ok) return null;
    return bandNotice(breakdown.priceCents, parsedCosts.value, active.parsed.value.params, active.parsed.value.bands);
  }, [breakdown, parsedCosts, active]);

  const search = () => {
    setSearchError(null);
    startSearch(async () => {
      const response = await searchCalculatorProductsAction(query);
      if (response.ok) setResults(response.items);
      else {
        setResults(null);
        setSearchError(response.error);
      }
    });
  };

  const pick = (item: CalculatorProduct) => {
    setProductLabel(item.label);
    if (item.averageCostCents !== null) {
      setCosts((current) => ({ ...current, cost: centsToInput(item.averageCostCents!) }));
      setCostFromProduct(true);
    } else {
      setCostFromProduct(false);
    }
    if (item.priceCents !== null) setPrice(centsToInput(item.priceCents));
    setResults(null);
  };

  const onMinimum = (value: string) => {
    setMinimumEdit(value);
    const bps = parsePercentToBps(value);
    if (bps !== null) {
      saveMinimumBps(window.localStorage, tenantId, bps);
      announce();
    }
  };

  const saveCurrent = () => {
    if (!breakdown) return;
    const quote: SavedQuote = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      savedAt: new Date().toISOString(),
      label: `${productLabel || "Sem produto"} · ${active.input.label}`,
      costs,
      mode,
      price,
      margin,
      rounding,
      channel: selected,
      summary: { priceCents: breakdown.priceCents, profitCents: breakdown.profitCents, marginBps: breakdown.marginBps },
    };
    saveQuote(window.localStorage, tenantId, quote);
    announce();
    setSavedNote("Cotação guardada neste navegador.");
  };

  const openQuote = (quote: SavedQuote) => {
    setCosts(quote.costs);
    setCostFromProduct(false);
    setMode(quote.mode);
    setPrice(quote.price);
    setMargin(quote.margin);
    setRounding(quote.rounding);
    if (channels.some((channel) => channel.key === quote.channel)) setSelected(quote.channel);
    setProductLabel(quote.label.split(" · ")[0] === "Sem produto" ? "" : quote.label.split(" · ")[0]!);
    setSavedNote(null);
  };

  const invalidCost = (field: keyof CostsInput) => !parsedCosts.ok && parsedCosts.field === field;
  const channelError = !active.parsed.ok ? active.parsed.field : null;

  const summaryBar = (
    <div
      aria-label="Resumo do resultado"
      className="fixed inset-x-0 bottom-16 z-40 flex items-center justify-between gap-3 border-t border-line bg-panel px-4 py-2 md:hidden"
      data-testid="calc-summary-bar"
      role="region"
    >
      {breakdown && result?.ok ? (
        <>
          <div className="flex min-w-0 flex-col">
            <span className="font-label text-label-sm text-fg-muted">{mode === "margin" ? "Preço sugerido" : "Preço"}</span>
            <span className="font-headline text-headline-sm tabular-nums text-fg" data-testid="calc-summary-price">{formatCents(result.priceCents)}</span>
          </div>
          <div className="flex min-w-0 flex-col items-end">
            <span className="font-label text-label-sm text-fg-muted">Sobra {marginText(breakdown.marginBps)}</span>
            <span className="font-headline text-headline-sm tabular-nums text-fg" data-testid="calc-summary-profit">{formatCents(breakdown.profitCents)}</span>
          </div>
        </>
      ) : (
        <span className="font-body text-body-sm text-fg-muted" data-testid="calc-summary-empty">
          {result && !result.ok && result.reason === "impossible" ? "Margem impossível com essas taxas." : "Preencha o custo para ver o resultado."}
        </span>
      )}
    </div>
  );

  return (
    <div className="grid gap-6 pb-28 md:pb-0 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-w-0 flex-col gap-6">
        <section aria-labelledby="calc-product" className={cardClass}>
          <h2 className="font-headline text-headline-sm text-fg" id="calc-product">
            Produto
          </h2>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <Field label="Buscar produto (nome ou SKU)" onChange={setQuery} testId="calc-product-search" value={query} inputMode="text" />
            </div>
            <button className={buttonClassName({ variant: "secondary" })} data-testid="calc-product-search-button" disabled={searching} onClick={search} type="button">
              {searching ? "Buscando…" : "Buscar"}
            </button>
          </div>
          {searchError ? (
            <p className="font-body text-body-sm text-critical" role="alert">
              {searchError}
            </p>
          ) : null}
          {results ? (
            results.length === 0 ? (
              <p className="font-body text-body-sm text-fg-muted" data-testid="calc-product-empty">
                Nenhum produto encontrado. Você também pode digitar o custo à mão.
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-line rounded-lg border border-line" data-testid="calc-product-results">
                {results.map((item) => (
                  <li key={`${item.productId}:${item.variantId ?? ""}`}>
                    <button className="flex min-h-11 w-full flex-col items-start gap-0.5 px-3 py-2 text-left hover:bg-raised" data-testid="calc-product-option" onClick={() => pick(item)} type="button">
                      <span className="font-body text-body-sm text-fg">{item.label}</span>
                      <span className="font-body text-body-sm tabular-nums text-fg-muted">
                        {item.averageCostCents !== null ? `custo ${formatCents(item.averageCostCents)}` : "sem custo registrado"}
                        {item.priceCents !== null ? ` · preço ${formatCents(item.priceCents)}` : ""}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
          {productLabel ? (
            <p className="font-body text-body-sm text-fg-muted" data-testid="calc-product-selected">
              Produto: <strong className="font-label text-fg">{productLabel}</strong>
            </p>
          ) : null}
        </section>

        <section aria-labelledby="calc-costs" className={cardClass}>
          <h2 className="font-headline text-headline-sm text-fg" id="calc-costs">
            Custos do produto
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              hint={costFromProduct ? "Preenchido com o custo médio do seu estoque. Você pode mudar." : "Digite o custo ou busque um produto acima."}
              invalid={invalidCost("cost")}
              label="Custo do produto"
              onChange={(value) => setCost("cost", value)}
              suffix="R$"
              testId="calc-cost"
              value={costs.cost}
            />
            <Field invalid={invalidCost("packaging")} label="Embalagem" onChange={(value) => setCost("packaging", value)} suffix="R$" testId="calc-packaging" value={costs.packaging} />
            <Field invalid={invalidCost("other")} label="Outros custos" onChange={(value) => setCost("other", value)} suffix="R$" testId="calc-other" value={costs.other} />
            <Field
              hint="Simples Nacional: confira sua alíquota com o contador."
              invalid={invalidCost("tax")}
              label="Imposto"
              onChange={(value) => setCost("tax", value)}
              suffix="%"
              testId="calc-tax"
              value={costs.tax}
            />
            <Field invalid={invalidCost("ads")} label="Anúncios" onChange={(value) => setCost("ads", value)} suffix="% do preço" testId="calc-ads" value={costs.ads} />
          </div>
        </section>

        <section aria-labelledby="calc-mode" className={cardClass}>
          <h2 className="font-headline text-headline-sm text-fg" id="calc-mode">
            O que você quer saber?
          </h2>
          <div className="flex flex-wrap gap-2">
            <SegButton active={mode === "price"} onClick={() => setMode("price")} testId="calc-mode-price">
              Tenho o preço
            </SegButton>
            <SegButton active={mode === "margin"} onClick={() => setMode("margin")} testId="calc-mode-margin">
              Quero esta margem
            </SegButton>
          </div>
          {mode === "price" ? (
            <div className="max-w-xs">
              <Field invalid={price.trim() !== "" && priceCents === null} label="Preço de venda" onChange={setPrice} suffix="R$" testId="calc-price" value={price} />
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field invalid={marginBps === null} label="Margem desejada" onChange={setMargin} suffix="% do preço" testId="calc-margin" value={margin} />
              <div className="flex flex-col gap-1.5">
                <label className="font-label text-label-md text-fg-muted" htmlFor="calc-rounding">
                  Arredondar o preço
                </label>
                <select
                  className="field-focus w-full rounded-field border border-line bg-field px-3 py-2.5 font-body text-body-sm text-fg focus:outline-none"
                  data-testid="calc-rounding"
                  id="calc-rounding"
                  onChange={(event) => setRounding(event.target.value as RoundingMode)}
                  value={rounding}
                >
                  <option value="none">Sem arredondar</option>
                  <option value="90">Para ,90</option>
                  <option value="99">Para ,99</option>
                </select>
              </div>
            </div>
          )}
          <div className="max-w-xs">
            <Field hint="Abaixo disso o resultado fica amarelo. Guardado só neste navegador." label="Meu mínimo de margem" onChange={onMinimum} suffix="%" testId="calc-minimum" value={minimum} />
          </div>
        </section>

        <section aria-labelledby="calc-channel" className={cardClass}>
          <h2 className="font-headline text-headline-sm text-fg" id="calc-channel">
            Canal de venda
          </h2>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Escolha o canal">
            {channels.map((channel) => (
              <SegButton active={selected === channel.key} key={channel.key} onClick={() => setSelected(channel.key)} testId={`calc-channel-${channel.key}`}>
                {channel.label}
              </SegButton>
            ))}
          </div>
          <p className="font-body text-body-sm text-fg-muted" data-testid="calc-channel-note">
            {active.input.note}
          </p>
          {active.input.source !== "rule" && active.input.key !== "site" && active.input.key !== "pos" ? (
            <p className="font-body text-body-sm text-fg-muted">
              Para usar os seus números de verdade, cadastre a regra em{" "}
              <Link className="font-label text-label-md text-accent-fg underline-offset-2 hover:underline" href={marginHref}>
                Financeiro → Margem
              </Link>
              .
            </p>
          ) : null}
          {active.incomplete ? (
            <p className="rounded-lg bg-warning-bg px-3 py-2 font-body text-body-sm text-warning" data-testid="calc-channel-incomplete" role="status">
              Preencha a comissão ou as taxas deste canal: sem elas o lucro ficaria maior do que é.
            </p>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field invalid={channelError === "commission"} label="Comissão" onChange={(value) => updateChannel(selected, { commission: value })} suffix="%" testId="calc-commission" value={active.input.commission} />
            <Field invalid={channelError === "fixedFee"} label="Taxa fixa por venda" onChange={(value) => updateChannel(selected, { fixedFee: value })} suffix="R$" testId="calc-fixed-fee" value={active.input.fixedFee} />
            <Field invalid={channelError === "shipping"} label="Frete pago por você" onChange={(value) => updateChannel(selected, { shipping: value })} suffix="R$" testId="calc-shipping" value={active.input.shipping} />
          </div>

          {isMarketplaceKey(active.input.key) || active.input.bands.length > 0 ? (
            <div className="flex flex-col gap-3" data-testid="calc-bands">
              <h3 className="font-label text-label-lg text-fg">Faixas de preço</h3>
              <p className="font-body text-body-sm text-fg-muted">Em cada faixa, o que você preencher vale no lugar dos valores acima. Campo vazio usa o valor do canal.</p>
              {active.input.bands.map((band, index) => (
                <div className="grid grid-cols-2 gap-3 rounded-lg border border-line p-3 sm:grid-cols-5" data-testid="calc-band-row" key={index}>
                  <Field invalid={channelError === "bands"} label="A partir de" onChange={(value) => updateBand(selected, index, { from: value })} suffix="R$" testId="calc-band-from" value={band.from} />
                  <Field label="Comissão" onChange={(value) => updateBand(selected, index, { commission: value })} suffix="%" testId="calc-band-commission" value={band.commission} />
                  <Field label="Taxa fixa" onChange={(value) => updateBand(selected, index, { fixedFee: value })} suffix="R$" testId="calc-band-fixed" value={band.fixedFee} />
                  <Field label="Frete" onChange={(value) => updateBand(selected, index, { shipping: value })} suffix="R$" testId="calc-band-shipping" value={band.shipping} />
                  <div className="flex items-end">
                    <button
                      className={buttonClassName({ variant: "ghost", size: "sm" })}
                      data-testid="calc-band-remove"
                      onClick={() => updateChannel(selected, { bands: active.input.bands.filter((_, i) => i !== index) })}
                      type="button"
                    >
                      Remover faixa
                    </button>
                  </div>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <button
                  className={buttonClassName({ variant: "secondary", size: "sm" })}
                  data-testid="calc-band-add"
                  onClick={() => updateChannel(selected, { bands: [...active.input.bands, { from: "", commission: "", fixedFee: "", shipping: "" }] })}
                  type="button"
                >
                  Adicionar faixa
                </button>
                <button
                  className={buttonClassName({ variant: "ghost", size: "sm" })}
                  data-testid="calc-band-reference"
                  onClick={() => updateChannel(selected, { bands: referenceBands(selected) })}
                  type="button"
                >
                  Usar faixas de referência
                </button>
              </div>
            </div>
          ) : null}
        </section>
      </div>

      <aside aria-label="Resultado" className="flex min-w-0 flex-col gap-6 lg:sticky lg:top-6 lg:self-start">
        <section className={cardClass} data-testid="calc-result">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-headline text-headline-sm text-fg">{mode === "margin" ? "Preço sugerido" : "Nesta venda sobra"}</h2>
            {level ? (
              <StatusBadge badge="calc-level" tone={LEVEL_TONE[level]}>
                <span data-level={level} data-testid="calc-result-level">
                  {LEVEL_LABEL[level]}
                </span>
              </StatusBadge>
            ) : null}
          </div>

          {!inputsValid && (!parsedCosts.ok || channelError || marginBps === null || priceCents === null) ? (
            <p className="font-body text-body-sm text-critical" data-testid="calc-invalid" role="alert">
              Confira os campos marcados em vermelho.
            </p>
          ) : null}

          {result && !result.ok && result.reason === "impossible" ? (
            <p className="font-body text-body-md text-fg" data-testid="calc-impossible" role="status">
              {IMPOSSIBLE}
            </p>
          ) : null}
          {result && !result.ok && result.reason === "no_cost" ? (
            <p className="font-body text-body-md text-fg-muted" data-testid="calc-no-cost" role="status">
              Informe o custo do produto para calcular o preço.
            </p>
          ) : null}
          {!result && parsedCosts.ok && mode === "price" ? (
            <p className="font-body text-body-md text-fg-muted" data-testid="calc-need-price" role="status">
              Digite o preço de venda para ver quanto sobra.
            </p>
          ) : null}
          {active.incomplete ? (
            <p className="font-body text-body-sm text-warning" data-testid="calc-result-incomplete">
              Faltam as taxas de {active.input.label}: o resultado abaixo ainda não conta comissão, taxa fixa nem frete.
            </p>
          ) : null}

          {breakdown && result?.ok ? (
            <>
              <div className="flex flex-col gap-1">
                {mode === "margin" ? (
                  <p className="font-label text-label-md text-fg-muted">Venda por</p>
                ) : null}
                <span className="font-display text-display-sm tabular-nums text-fg" data-cents={result.priceCents} data-testid="calc-result-price">
                  <AnimatedMoney cents={result.priceCents} />
                </span>
              </div>
              <dl className="flex flex-col divide-y divide-line font-body text-body-sm" data-testid="calc-cascade">
                <Row label="Preço de venda" cents={breakdown.priceCents} testId="price" />
                <Row label="Custo do produto" cents={-breakdown.costCents} testId="cost" />
                {breakdown.packagingCents > 0 ? <Row label="Embalagem" cents={-breakdown.packagingCents} testId="packaging" /> : null}
                {breakdown.otherCents > 0 ? <Row label="Outros custos" cents={-breakdown.otherCents} testId="other" /> : null}
                <Row label={`Comissão (${formatBps(breakdown.params.commissionBps)})`} cents={-breakdown.commissionCents} testId="commission" />
                {breakdown.fixedFeeCents > 0 ? <Row label="Taxa fixa" cents={-breakdown.fixedFeeCents} testId="fixed" /> : null}
                {breakdown.shippingCents > 0 ? <Row label="Frete pago por você" cents={-breakdown.shippingCents} testId="shipping" /> : null}
                {breakdown.taxCents > 0 ? <Row label="Imposto" cents={-breakdown.taxCents} testId="tax" /> : null}
                {breakdown.adsCents > 0 ? <Row label="Anúncios" cents={-breakdown.adsCents} testId="ads" /> : null}
              </dl>
              <div className="flex flex-col gap-1 rounded-lg bg-raised px-3 py-3">
                <span className="font-label text-label-md text-fg-muted">Sobra</span>
                <span className="font-headline text-headline-md tabular-nums text-fg" data-cents={breakdown.profitCents} data-testid="calc-result-profit">
                  <AnimatedMoney cents={breakdown.profitCents} />
                </span>
                <span className="font-body text-body-sm tabular-nums text-fg-muted">
                  Margem <strong className="font-label text-fg" data-testid="calc-result-margin">{marginText(breakdown.marginBps)}</strong> · Markup{" "}
                  <strong className="font-label text-fg" data-testid="calc-result-markup">{breakdown.markup === null ? "—" : `${breakdown.markup.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}×`}</strong>
                </span>
              </div>
              {notice ? (
                <p className="rounded-lg bg-warning-bg px-3 py-2 font-body text-body-sm text-warning" data-testid="calc-band-notice" role="status">
                  Seu preço está {notice.side === "below" ? "logo abaixo" : "logo acima"} da faixa de {formatCents(notice.boundaryCents)}. Em {formatCents(notice.justBelow.priceCents)} sobram{" "}
                  {formatCents(notice.justBelow.profitCents)}; em {formatCents(notice.atBoundary.priceCents)} sobram {formatCents(notice.atBoundary.profitCents)}.
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-3">
                <button className={buttonClassName({ variant: "secondary" })} data-testid="calc-save" onClick={saveCurrent} type="button">
                  Guardar cotação
                </button>
                {savedNote ? (
                  <span className="font-body text-body-sm text-fg-muted" data-testid="calc-saved-note" role="status">
                    {savedNote}
                  </span>
                ) : null}
              </div>
            </>
          ) : null}
        </section>

        <section aria-labelledby="calc-compare" className={cardClass} data-testid="calc-compare">
          <h2 className="font-headline text-headline-sm text-fg" id="calc-compare">
            Comparar canais
          </h2>
          <ul className="flex flex-col divide-y divide-line">
            {comparison.map(({ entry, row }) => {
              const done = row?.result.ok ? row.result : null;
              const rowLevel = done ? marginLevel(done.breakdown, minimumBps) : null;
              return (
                <li className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0" data-channel-row={entry.input.key} key={entry.input.key}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-label text-label-md text-fg">{entry.input.label}</span>
                    {rowLevel ? <StatusBadge tone={LEVEL_TONE[rowLevel]}>{LEVEL_LABEL[rowLevel]}</StatusBadge> : null}
                  </div>
                  {entry.incomplete ? (
                    <span className="font-body text-body-sm text-fg-muted" data-testid="calc-compare-incomplete">
                      Preencha as taxas deste canal.
                    </span>
                  ) : done ? (
                    <span className="font-body text-body-sm tabular-nums text-fg-muted">
                      Preço <strong className="font-label text-fg" data-cents={done.priceCents} data-testid="calc-compare-price">{formatCents(done.priceCents)}</strong> · sobra{" "}
                      <strong className="font-label text-fg" data-cents={done.breakdown.profitCents} data-testid="calc-compare-profit">{formatCents(done.breakdown.profitCents)}</strong> ({marginText(done.breakdown.marginBps)})
                    </span>
                  ) : row && !row.result.ok && row.result.reason === "impossible" ? (
                    <span className="font-body text-body-sm text-fg-muted" data-testid="calc-compare-impossible">
                      Margem impossível com as taxas deste canal.
                    </span>
                  ) : (
                    <span className="font-body text-body-sm text-fg-muted">Preencha os campos para comparar.</span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        <section aria-labelledby="calc-quotes" className={cardClass} data-testid="calc-quotes">
          <h2 className="font-headline text-headline-sm text-fg" id="calc-quotes">
            Cotações guardadas
          </h2>
          {quotes.length === 0 ? (
            <p className="font-body text-body-sm text-fg-muted">Nenhuma ainda. Ficam só neste navegador, as últimas 10.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {quotes.map((quote) => (
                <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0" data-testid="calc-quote" key={quote.id}>
                  <span className="font-body text-body-sm text-fg">{quote.label}</span>
                  <span className="font-body text-body-sm tabular-nums text-fg-muted">
                    Preço {formatCents(quote.summary.priceCents)} · sobra {formatCents(quote.summary.profitCents)}
                  </span>
                  <div className="flex gap-2">
                    <button className={buttonClassName({ variant: "secondary", size: "sm" })} data-testid="calc-quote-open" onClick={() => openQuote(quote)} type="button">
                      Abrir
                    </button>
                    <button className={buttonClassName({ variant: "ghost", size: "sm" })} data-testid="calc-quote-delete" onClick={() => {
                        deleteQuote(window.localStorage, tenantId, quote.id);
                        announce();
                      }} type="button">
                      Apagar
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </aside>
      {summaryBar}
    </div>
  );
}

function isMarketplaceKey(key: MarginChannel): boolean {
  return key === "mercadolivre" || key === "shopee" || key === "tiktokshop";
}

function Row({ label, cents, testId }: { label: string; cents: number; testId: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="whitespace-nowrap tabular-nums text-fg" data-cents={cents} data-testid={`calc-row-${testId}`}>
        {cents < 0 ? `− ${formatCents(-cents)}` : formatCents(cents)}
      </dd>
    </div>
  );
}
