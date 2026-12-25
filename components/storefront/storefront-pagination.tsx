import Link from "next/link";

import { listingHref, paginationItems, type ListingPageInfo } from "@/features/storefront/listing-page";
import type { SortOrder } from "@/features/storefront/listing-sort";

const ITEM =
  "flex min-h-11 min-w-11 items-center justify-center rounded-lg border px-3 font-label text-label-md transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--store-primary)]";
const LINK = `${ITEM} border-outline-variant/60 text-on-surface hover:border-[var(--store-primary)] hover:text-[var(--store-primary-text)]`;
const CURRENT = `${ITEM} border-[var(--store-primary)] bg-[var(--store-primary)] text-[var(--store-on-primary)]`;

/**
 * JON-222 visual 4 (item D) — páginas da lista. Links comuns (sem
 * JavaScript), que mantêm categoria, busca e ordem; some com uma página só.
 */
export function StorefrontPagination({
  storeSlug,
  listing,
  categorySlug,
  searchQuery,
  sortOrder,
  allProducts,
}: {
  storeSlug: string;
  listing: ListingPageInfo;
  categorySlug?: string;
  searchQuery?: string;
  sortOrder?: SortOrder;
  allProducts?: boolean;
}) {
  const { page, pageCount } = listing;
  if (pageCount <= 1) return null;
  const href = (pagina: number) => listingHref(storeSlug, { categoria: categorySlug, q: searchQuery, ordem: sortOrder, pagina, todos: allProducts });

  return (
    <nav aria-label="Páginas da lista" className="mt-8 flex flex-col items-center gap-3" data-testid="listing-pagination">
      <ul className="flex flex-wrap items-center justify-center gap-2">
        {page > 1 ? (
          <li>
            <Link className={LINK} href={href(page - 1)} rel="prev">
              <span aria-hidden className="material-symbols-outlined text-[18px]">chevron_left</span>
              <span className="sr-only sm:not-sr-only sm:ml-1">Anterior</span>
            </Link>
          </li>
        ) : null}
        {paginationItems(page, pageCount).map((item, index) =>
          item === "gap" ? (
            <li aria-hidden className="px-1 font-label text-label-md text-on-surface-variant" key={`gap-${index}`}>
              …
            </li>
          ) : (
            <li key={item}>
              {item === page ? (
                <span aria-current="page" aria-label={`Página ${item}, atual`} className={CURRENT}>
                  {item}
                </span>
              ) : (
                <Link aria-label={`Página ${item}`} className={LINK} href={href(item)}>
                  {item}
                </Link>
              )}
            </li>
          ),
        )}
        {page < pageCount ? (
          <li>
            <Link className={LINK} href={href(page + 1)} rel="next">
              <span className="sr-only sm:not-sr-only sm:mr-1">Próxima</span>
              <span aria-hidden className="material-symbols-outlined text-[18px]">chevron_right</span>
            </Link>
          </li>
        ) : null}
      </ul>
      <p className="font-body text-body-sm text-on-surface-variant" data-testid="listing-page-status">
        Página {page} de {pageCount}
      </p>
    </nav>
  );
}
