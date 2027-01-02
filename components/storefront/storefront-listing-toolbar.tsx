"use client";

import { productCountLabel, SORT_LABELS, SORT_ORDERS, type SortOrder } from "@/features/storefront/listing-sort";

/**
 * JON-222 ordem visual 3 (item 4) — total de itens e ordenação acima da lista,
 * igual nos 5 modelos (cores pelos tokens do tema da loja). Formulário GET
 * nativo: com JavaScript a lista reordena ao escolher; sem JavaScript, o botão
 * "Ordenar" envia. Categoria e busca ativas seguem junto.
 */
export function StorefrontListingToolbar({
  storeSlug,
  count,
  sortOrder,
  categorySlug,
  searchQuery,
  allProducts,
}: {
  storeSlug: string;
  count: number;
  sortOrder: SortOrder;
  categorySlug?: string;
  searchQuery?: string;
  /** Lista inteira (`?todos=1`): segue junto ao ordenar. */
  allProducts?: boolean;
}) {
  return (
    <form
      action={`/loja/${storeSlug}#produtos`}
      className="mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-left md:mb-3"
      data-testid="listing-toolbar"
      method="get"
    >
      <p aria-live="polite" className="font-body text-body-sm text-on-surface-variant" data-testid="listing-count">
        {productCountLabel(count)}
      </p>
      {categorySlug ? <input name="categoria" type="hidden" value={categorySlug} /> : null}
      {searchQuery ? <input name="q" type="hidden" value={searchQuery} /> : null}
      {allProducts && !categorySlug && !searchQuery ? <input name="todos" type="hidden" value="1" /> : null}
      <div className="flex items-center gap-2">
        <label className="font-body text-body-sm text-on-surface-variant" htmlFor="ordem-lista">
          Ordenar por
        </label>
        <select
          className="min-h-11 rounded-lg border border-outline-variant/60 bg-surface px-3 font-body text-body-sm text-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--store-primary)]"
          defaultValue={sortOrder}
          id="ordem-lista"
          name="ordem"
          onChange={(event) => event.currentTarget.form?.requestSubmit()}
        >
          {SORT_ORDERS.map((order) => (
            <option key={order} value={order}>
              {SORT_LABELS[order]}
            </option>
          ))}
        </select>
        <noscript>
          <button className="min-h-11 rounded-lg border border-outline-variant/60 px-3 font-body text-body-sm text-on-surface" type="submit">
            Ordenar
          </button>
        </noscript>
      </div>
    </form>
  );
}
