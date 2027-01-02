import Link from "next/link";

import { monogramColors, storeHomeLabel, storefrontHref, storeInitials, type StoreBrand } from "@/features/painel/store-brand-model";

/**
 * F-marca — marca da loja no topo dos menus do painel. Sem logo enviado,
 * um monograma com as iniciais, na cor principal da loja (ou neutro).
 * A imagem e as iniciais são decorativas (o nome acessível está no link que as envolve); as iniciais saem de um
 * pseudo-elemento para não entrarem no texto visível do link (WCAG 2.5.3, "rótulo no nome").
 */
export function StoreMark({ brand, size = 36 }: { brand: StoreBrand; size?: number }) {
  const colors = monogramColors(brand.primaryColor);
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-field border border-line ${brand.logoUrl ? "" : "font-headline font-semibold leading-none after:content-[attr(data-initials)]"}`}
      data-initials={brand.logoUrl ? undefined : storeInitials(brand.name)}
      data-testid={brand.logoUrl ? "store-logo" : "store-monogram"}
      style={{ width: size, height: size, ...(brand.logoUrl ? { background: "var(--surface-raised)" } : { ...colors, fontSize: Math.round(size * 0.4) }) }}
    >
      {brand.logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- logo do lojista em bucket público, tamanho fixo pequeno
        <img alt="" className="h-full w-full object-contain" height={size} src={brand.logoUrl} width={size} />
      ) : null}
    </span>
  );
}

/** Topo do menu A: logo ou monograma, nome da loja em destaque e "Ver minha loja ↗" logo abaixo. */
export function StoreBrandBlock({ brand }: { brand: StoreBrand }) {
  return (
    <div className="flex items-center gap-3" data-testid="store-brand">
      <Link aria-label={storeHomeLabel(brand.name)} className="flex min-w-0 flex-1 items-center gap-3 rounded-field" href="/painel">
        <StoreMark brand={brand} />
        <span className="min-w-0 truncate font-headline text-body-md font-semibold text-fg" data-testid="store-brand-name" title={brand.name}>
          {brand.name}
        </span>
      </Link>
    </div>
  );
}

export function ViewStoreLink({ brand, className = "" }: { brand: StoreBrand; className?: string }) {
  return (
    <a className={`inline-flex min-h-6 items-center gap-1 font-label text-label-sm text-fg-muted transition-colors hover:text-fg ${className}`} data-testid="view-store-link" href={storefrontHref(brand.slug)} rel="noopener" target="_blank">
      Ver minha loja <span aria-hidden="true">↗</span>
    </a>
  );
}
