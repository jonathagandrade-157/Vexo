"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { confirmListingLinkAction, linkListingAction, searchLinkCatalogAction } from "@/features/sales-channels/stock-actions";
import type { LinkCatalogItem } from "@/features/sales-channels/stock-schema";

interface LineLinkerProps {
  /** Linha de um pedido importado... */
  orderId?: string;
  lineId?: string;
  /** ...ou anúncio do catálogo do canal (vínculo antes da venda). */
  listingId?: string;
  lineTitle: string;
  sellerSku: string | null;
  hasLink: boolean;
}

function candidateLabel(item: LinkCatalogItem): string {
  return item.variantLabel ? `${item.productName} — ${item.variantLabel}` : item.productName;
}

function candidateKey(item: LinkCatalogItem): string {
  return `${item.productId}:${item.variantId ?? ""}`;
}

/**
 * Vincula uma linha importada a um produto/variação do catálogo. O SKU do
 * anúncio sugere candidatos, mas nada é gravado sem o clique em
 * "Confirmar vínculo", mesmo quando há uma única sugestão.
 */
export function LineLinker({ orderId, lineId, listingId, lineTitle, sellerSku, hasLink }: LineLinkerProps) {
  const router = useRouter();
  const [open, setOpen] = useState(!hasLink);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LinkCatalogItem[]>([]);
  const [suggestions, setSuggestions] = useState<LinkCatalogItem[]>([]);
  const [selected, setSelected] = useState<LinkCatalogItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const requestRef = useRef(0);

  useEffect(() => {
    if (!open || !sellerSku) return;
    let cancelled = false;
    void searchLinkCatalogAction({ query: sellerSku }).then((r) => {
      if (!cancelled && r.ok) setSuggestions(r.data.filter((i) => i.exactMatch));
    });
    return () => {
      cancelled = true;
    };
  }, [open, sellerSku]);

  useEffect(() => {
    if (!open) return;
    const term = query.trim();
    const id = ++requestRef.current;
    const handle = setTimeout(() => {
      if (term.length < 2) {
        setResults([]);
        return;
      }
      void searchLinkCatalogAction({ query: term }).then((r) => {
        if (id !== requestRef.current) return;
        if (r.ok) setResults(r.data);
        else setError(r.error);
      });
    }, 250);
    return () => clearTimeout(handle);
  }, [open, query]);

  if (!open) {
    return (
      <button
        className="w-fit rounded-lg border border-outline-variant/50 px-3 py-1.5 font-label text-label-sm text-on-surface transition-colors hover:border-primary/50"
        onClick={() => setOpen(true)}
        type="button"
      >
        Trocar vínculo
      </button>
    );
  }

  const confirm = () => {
    if (!selected) return;
    setError(null);
    startTransition(async () => {
      const result = listingId
        ? await linkListingAction({ listingId, productId: selected.productId, variantId: selected.variantId })
        : await confirmListingLinkAction({ orderId: orderId ?? "", lineId: lineId ?? "", productId: selected.productId, variantId: selected.variantId });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSelected(null);
      setOpen(false);
      router.refresh();
    });
  };

  const renderOption = (item: LinkCatalogItem, suggested: boolean) => {
    const isSelected = selected !== null && candidateKey(selected) === candidateKey(item);
    return (
      <li key={`${suggested ? "s" : "r"}-${candidateKey(item)}`}>
        <button
          aria-label={`Selecionar ${candidateLabel(item)}`}
          aria-pressed={isSelected}
          className={`flex w-full flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors ${
            isSelected ? "border-primary bg-primary/10" : "border-surface-container-highest hover:border-primary/50"
          }`}
          onClick={() => setSelected(item)}
          type="button"
        >
          <span className="font-body text-body-sm text-on-surface">{candidateLabel(item)}</span>
          <span className="font-body text-body-sm text-on-surface-variant">
            {[item.sku ? `SKU ${item.sku}` : null, item.barcode ? `Cód. ${item.barcode}` : null, item.stockQuantity === null ? "Sem controle de estoque" : `Saldo: ${item.stockQuantity}`]
              .filter(Boolean)
              .join(" · ")}
            {suggested ? " · Sugestão pelo SKU do anúncio" : ""}
          </span>
        </button>
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-surface-container-highest bg-surface-container-low/40 p-3">
      {suggestions.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="font-label text-label-sm uppercase text-on-surface-variant">Sugestão</p>
          <ul className="flex flex-col gap-2">{suggestions.map((s) => renderOption(s, true))}</ul>
        </div>
      ) : null}
      <label className="flex flex-col gap-1.5">
        <span className="font-label text-label-sm uppercase text-on-surface-variant">Procurar no catálogo</span>
        <input
          aria-label={`Procurar variação para ${lineTitle}`}
          className="input-focus-glow w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2 font-body text-body-sm text-on-surface focus:outline-none"
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Nome, SKU ou código de barras"
          type="search"
          value={query}
        />
      </label>
      {results.length > 0 ? <ul className="flex max-h-64 flex-col gap-2 overflow-y-auto">{results.map((r) => renderOption(r, false))}</ul> : null}
      {query.trim().length >= 2 && results.length === 0 ? (
        <p className="font-body text-body-sm text-on-surface-variant">Nenhum produto encontrado.</p>
      ) : null}
      {selected ? (
        <p className="font-body text-body-sm text-on-surface" role="status">
          Selecionado: <strong>{candidateLabel(selected)}</strong>
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          className="rounded-lg bg-primary-container px-4 py-2 font-label text-label-md text-on-primary-container transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
          disabled={!selected || pending}
          onClick={confirm}
          type="button"
        >
          {pending ? "Confirmando…" : "Confirmar vínculo"}
        </button>
        {hasLink ? (
          <button
            className="rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-md text-on-surface-variant"
            onClick={() => {
              setOpen(false);
              setSelected(null);
            }}
            type="button"
          >
            Cancelar
          </button>
        ) : null}
      </div>
      {error ? (
        <p className="font-body text-body-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
