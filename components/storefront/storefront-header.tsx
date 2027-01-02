import Image from "next/image";
import Link from "next/link";

import { SearchSuggestInput } from "@/components/storefront/search-suggest-input";
import { StorefrontMobileNav } from "@/components/storefront/storefront-mobile-nav";
import type { StorefrontTemplate } from "@/features/settings/appearance-schema";
import { getTenantMediaPublicUrl } from "@/features/settings/logo-storage";
import { AnimatedCount } from "@/components/ui/animated-number";
import { IconCore as Icon } from "@/components/ui/icon-core";

/**
 * Sprint 1 — Fase B2 §4. UM Header compartilhado pelos 5 templates —
 * nunca 5 componentes independentes. `variant` só troca classes
 * (cor/tipografia/alinhamento); logo, nome, navegação, busca, carrinho e
 * responsividade são exatamente os mesmos para qualquer template.
 *
 * Navegação fixa (nunca lida de configuração, nunca outros itens):
 * Início · Produtos · Categorias · Promoções · Sobre — sempre um link
 * absoluto para `/loja/{slug}` + âncora, porque a mesma navegação é usada
 * tanto na Home (rola até a seção) quanto em `/carrinho`/`/checkout`/
 * `/pedido/*` (volta para a Home e rola).
 */
const NAV_ITEMS: { label: string; anchor: string }[] = [
  { label: "Início", anchor: "" },
  { label: "Produtos", anchor: "#produtos" },
  { label: "Categorias", anchor: "#categorias" },
  { label: "Promoções", anchor: "#promocoes" },
  { label: "Sobre", anchor: "#sobre" },
];
/** Sem categoria ativa a Home não tem `#categorias`; sem promoção, não tem `#promocoes`: o link sai. */
function navItemsFor(showCategories: boolean, showPromotions: boolean) {
  return NAV_ITEMS.filter((item) => (showCategories || item.anchor !== "#categorias") && (showPromotions || item.anchor !== "#promocoes"));
}

/**
 * Sprint 1 — Fase B3. `logoUrl` normalmente é um PATH no bucket
 * `tenant-media` (`getTenantMediaPublicUrl` resolve a URL pública). O
 * editor de Aparência (`/painel/aparencia`) reaproveita este mesmo
 * componente dentro do preview ao vivo, e ali precisa mostrar uma logo
 * recém-selecionada (ainda não enviada) via `URL.createObjectURL` — uma
 * blob: URL já resolvida, não um path. Reconhecer esse caso evita
 * `getTenantMediaPublicUrl` produzir uma URL inválida (bucket + blob:...
 * concatenados); a storefront pública nunca passa um path começando com
 * esses prefixos, então o comportamento real não muda.
 */
function isResolvedLogoUrl(value: string): boolean {
  return value.startsWith("http://") || value.startsWith("https://") || value.startsWith("blob:") || value.startsWith("data:");
}

function resolveLogoSrc(logoUrl: string): string {
  return isResolvedLogoUrl(logoUrl) ? logoUrl : getTenantMediaPublicUrl(logoUrl);
}

interface HeaderVariantStyle {
  wrapper: string;
  bar: string;
  logo: string;
  nav: string;
  navLink: string;
  searchWrap: string;
  searchInput: string;
  icon: string;
  /**
   * JON-222 visual 4 — busca abaixo de 640 px (antes não havia). "row": campo
   * inteiro numa linha sob o cabeçalho (Mercado e Tecnologia, em que buscar é o
   * caminho principal). "toggle": botão de 44 px que abre o campo; Premium usa
   * o botão em toda largura, porque não tem campo no cabeçalho.
   */
  mobileSearch: "row" | "toggle";
  /** Classe do campo aberto pelo botão / da linha do celular (tema do modelo). */
  panelInput: string;
}

const LIGHT_PANEL_INPUT =
  "min-h-11 w-full rounded-lg border border-neutral-300 bg-white py-2 pl-10 pr-3 font-body text-body-md text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-[var(--store-primary)]/40";

const VARIANT_STYLES: Record<StorefrontTemplate, HeaderVariantStyle> = {
  commerce: {
    wrapper: "border-b border-neutral-200 bg-white/90 backdrop-blur-md",
    bar: "flex-row items-center justify-between gap-4 py-3",
    logo: "font-display text-lg font-bold tracking-tight text-neutral-900",
    nav: "hidden items-center gap-6 md:flex",
    navLink: "font-label text-label-md text-neutral-600 transition-colors hover:text-[var(--store-primary-text)]",
    searchWrap: "hidden flex-1 max-w-sm sm:block",
    searchInput:
      "w-full rounded-lg border border-neutral-200 bg-neutral-50 py-1.5 pl-10 pr-3 font-body text-body-sm text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[var(--store-primary)]/30",
    icon: "text-neutral-700",
    mobileSearch: "toggle",
    panelInput: LIGHT_PANEL_INPUT,
  },
  premium: {
    wrapper: "border-b border-neutral-200 bg-white",
    // Uma linha também no celular: o nome em caixa alta e espaçado continua sendo a assinatura do modelo.
    bar: "flex-row items-center justify-between gap-3 py-4 md:py-6",
    logo: "font-display text-lg font-semibold  tracking-[0.2em] text-neutral-900 md:text-xl md:tracking-[0.3em]",
    nav: "hidden items-center gap-8 md:flex",
    navLink:
      "font-label text-label-sm   text-neutral-500 transition-colors hover:text-[var(--store-primary-text)]",
    searchWrap: "hidden",
    searchInput: "hidden",
    icon: "text-neutral-800",
    mobileSearch: "toggle",
    panelInput: LIGHT_PANEL_INPUT,
  },
  minimal: {
    wrapper: "border-b border-neutral-100 bg-white",
    bar: "flex-row items-center justify-between gap-4 py-4",
    logo: "font-display text-base font-medium text-neutral-900",
    nav: "hidden items-center gap-6 md:flex",
    navLink: "font-label text-label-sm   text-neutral-500 transition-colors hover:text-neutral-900",
    searchWrap: "hidden sm:block",
    searchInput:
      "w-48 border-0 border-b border-neutral-200 bg-transparent py-1.5 pl-9 pr-2 font-body text-body-sm text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-900",
    icon: "text-neutral-500",
    mobileSearch: "toggle",
    panelInput: LIGHT_PANEL_INPUT,
  },
  editorial: {
    wrapper: "border-b border-neutral-200 bg-white",
    bar: "flex-row items-center justify-between gap-4 py-4",
    logo: "font-display text-lg italic tracking-tight text-neutral-900",
    nav: "hidden items-center gap-6 md:flex",
    navLink: "font-label text-label-md text-neutral-600 transition-colors hover:text-[var(--store-primary-text)]",
    searchWrap: "hidden flex-1 max-w-xs sm:block",
    searchInput:
      "w-full rounded-none border-0 border-b border-neutral-300 bg-transparent py-1.5 pl-9 pr-3 font-body text-body-sm text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-900",
    icon: "text-neutral-700",
    mobileSearch: "toggle",
    panelInput: LIGHT_PANEL_INPUT,
  },
  fashion: {
    wrapper: "border-b border-white/10 bg-neutral-950",
    bar: "flex-row items-center justify-between gap-4 py-3",
    logo: "font-display text-lg font-black  tracking-tight text-[var(--store-primary-text)]",
    nav: "hidden items-center gap-6 md:flex",
    navLink: "font-label text-label-md   text-white/70 transition-colors hover:text-white",
    searchWrap: "hidden flex-1 max-w-sm sm:block",
    searchInput:
      "w-full rounded-lg border border-white/15 bg-white/5 py-1.5 pl-10 pr-3 font-body text-body-sm text-white placeholder:text-white/40 focus:outline-none focus:ring-2 focus:ring-[var(--store-primary)]/40",
    icon: "text-white",
    mobileSearch: "toggle",
    panelInput:
      "min-h-11 w-full rounded-lg border border-white/25 bg-white/10 py-2 pl-10 pr-3 font-body text-body-md text-white placeholder:text-white/60 focus:outline-none focus:ring-2 focus:ring-[var(--store-primary)]/50",
  },
  // JON-222 visual 4 — mercado: a busca é o caminho principal, então fica larga.
  mercado: {
    wrapper: "border-b border-neutral-200 bg-white",
    bar: "flex-row items-center justify-between gap-4 py-3",
    logo: "font-display text-lg font-bold tracking-tight text-neutral-900",
    nav: "hidden items-center gap-5 lg:flex",
    navLink: "font-label text-label-md text-neutral-600 transition-colors hover:text-[var(--store-primary-text)]",
    searchWrap: "hidden flex-1 max-w-xl sm:block",
    searchInput:
      "w-full rounded-full border border-neutral-300 bg-white py-2 pl-10 pr-4 font-body text-body-sm text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-[var(--store-primary)]/40",
    icon: "text-neutral-800",
    mobileSearch: "row",
    panelInput: LIGHT_PANEL_INPUT.replace("rounded-lg", "rounded-full"),
  },
  tecnologia: {
    wrapper: "border-b border-neutral-200 bg-white",
    bar: "flex-row items-center justify-between gap-4 py-3",
    logo: "font-display text-lg font-semibold tracking-tight text-neutral-900",
    nav: "hidden items-center gap-6 md:flex",
    navLink: "font-label text-label-md text-neutral-600 transition-colors hover:text-[var(--store-primary-text)]",
    searchWrap: "hidden flex-1 max-w-md sm:block",
    searchInput:
      "w-full rounded-md border border-neutral-300 bg-neutral-50 py-1.5 pl-10 pr-3 font-body text-body-sm text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-[var(--store-primary)]/40",
    icon: "text-neutral-800",
    mobileSearch: "row",
    panelInput: LIGHT_PANEL_INPUT.replace("rounded-lg", "rounded-md"),
  },
  beleza: {
    wrapper: "border-b border-neutral-200/70 bg-white",
    bar: "flex-row items-center justify-between gap-4 py-4",
    logo: "font-display text-xl tracking-tight text-neutral-900",
    nav: "hidden items-center gap-7 md:flex",
    navLink: "font-label text-label-md text-neutral-600 transition-colors hover:text-[var(--store-primary-text)]",
    searchWrap: "hidden max-w-xs flex-1 sm:block",
    searchInput:
      "w-full rounded-full border border-neutral-200 bg-neutral-50 py-1.5 pl-10 pr-3 font-body text-body-sm text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-[var(--store-primary)]/30",
    icon: "text-neutral-800",
    mobileSearch: "toggle",
    panelInput: LIGHT_PANEL_INPUT.replace("rounded-lg", "rounded-full"),
  },
};

export function StorefrontHeader({
  storeName,
  storeSlug,
  cartCount,
  searchQuery,
  logoUrl,
  variant = "commerce",
  showCategories,
  showPromotions,
}: {
  storeName: string;
  storeSlug: string;
  cartCount: number;
  searchQuery?: string;
  logoUrl?: string | null;
  variant?: StorefrontTemplate;
  /** Sem categoria ativa a Home não tem `#categorias`: o link sai do menu. */
  showCategories: boolean;
  showPromotions: boolean;
}) {
  const style = VARIANT_STYLES[variant] ?? VARIANT_STYLES.commerce;
  const navItems = navItemsFor(showCategories, showPromotions);
  const homeHref = `/loja/${storeSlug}`;

  return (
    // sticky (não fixed): o cabeçalho ocupa o próprio espaço, então a página começa sempre abaixo dele, qualquer que seja a altura do modelo, do nome da loja ou da largura.
    <header className={`sticky top-0 z-50 w-full ${style.wrapper}`}>
      <div className={`mx-auto flex max-w-container-max px-margin-mobile md:px-margin-desktop ${style.bar}`}>
        <Link className={`min-w-0 truncate ${style.logo}`} href={homeHref}>
          {/* Fallback obrigatório (Sprint 1 Fase B2 §12): sem logo, o nome da loja em texto continua sendo a identidade — nunca um espaço em branco. */}
          {logoUrl ? (
            <span className="relative flex h-8 w-8 items-center justify-center overflow-hidden rounded-full">
              <Image alt={storeName} className="object-contain" fill sizes="32px" src={resolveLogoSrc(logoUrl)} unoptimized={isResolvedLogoUrl(logoUrl)} />
            </span>
          ) : (
            storeName
          )}
        </Link>

        <nav className={style.nav}>
          {navItems.map((item) => (
            <Link className={style.navLink} href={`${homeHref}${item.anchor}`} key={item.label}>
              {item.label}
            </Link>
          ))}
        </nav>

        <form action={homeHref} className={style.searchWrap} method="get">
          <div className="relative">
            <Icon className={`pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 ${style.icon}`} name="search" size={18} />
            {variant === "tecnologia" ? (
              <SearchSuggestInput className={style.searchInput} defaultValue={searchQuery} storeSlug={storeSlug} />
            ) : (
              <input aria-label="Buscar produtos" className={style.searchInput} defaultValue={searchQuery} name="q" placeholder="Buscar produtos…" type="search" />
            )}
          </div>
        </form>

        {/* Busca, menu e carrinho juntos à direita: com justify-between soltos, no celular o menu ficava no meio. Sem position aqui: os painéis (absolute) seguem presos ao header. */}
        <div className="flex flex-shrink-0 items-center gap-1" data-testid="header-actions">
        {style.mobileSearch === "toggle" ? (
          // <details> nativo: abre e fecha sem JavaScript. Premium mostra em toda largura (não tem campo no cabeçalho).
          <details className={`group static flex-shrink-0 ${variant === "premium" ? "" : "sm:hidden"}`} data-testid="header-search-toggle">
            <summary
              aria-label="Buscar produtos"
              className={`inline-flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-full transition-opacity hover:opacity-70 [&::-webkit-details-marker]:hidden ${style.icon}`}
            >
              {/* Um ícone por vez: lupa fechado, X aberto. O hidden fica no invólucro. */}
              <span aria-hidden className="flex group-open:hidden" data-icon="search">
                <Icon name="search" size={24} />
              </span>
              <span aria-hidden className="hidden group-open:flex" data-icon="close">
                <Icon name="close" size={24} />
              </span>
            </summary>
            <div className={`absolute inset-x-0 top-full border-b shadow-sm ${style.wrapper}`}>
              <SearchForm action={homeHref} iconClassName={style.icon} inputClassName={style.panelInput} searchQuery={searchQuery} />
            </div>
          </details>
        ) : null}

        <StorefrontMobileNav
          homeHref={homeHref}
          iconClassName={style.icon}
          navItems={navItems}
          navLinkClassName={style.navLink}
          panelClassName={style.wrapper}
        />

        <Link
          aria-label={`Carrinho${cartCount > 0 ? ` — ${cartCount} ${cartCount === 1 ? "item" : "itens"}` : ""}`}
          className={`relative inline-flex min-h-11 min-w-11 flex-shrink-0 items-center justify-center rounded-full transition-opacity hover:opacity-70 ${style.icon}`}
          href={`${homeHref}/carrinho`}
        >
          <Icon name="shopping_cart" size={24} />
          {cartCount > 0 ? (
            <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--store-primary)] px-1 font-label text-label-sm text-[var(--store-on-primary)]">
              {cartCount > 99 ? "99+" : <AnimatedCount value={cartCount} />}
            </span>
          ) : null}
        </Link>
        </div>
      </div>
      {style.mobileSearch === "row" ? (
        <div className="sm:hidden" data-testid="header-search-row">
          <SearchForm action={homeHref} iconClassName={style.icon} inputClassName={style.panelInput} padTop={false} searchQuery={searchQuery} suggestStoreSlug={variant === "tecnologia" ? storeSlug : undefined} />
        </div>
      ) : null}
    </header>
  );
}

/** Busca do celular (e do Premium): GET para a página da loja, mantém o termo buscado; funciona sem JavaScript. */
function SearchForm({
  action,
  searchQuery,
  inputClassName,
  iconClassName,
  padTop = true,
  suggestStoreSlug,
}: {
  action: string;
  searchQuery?: string;
  inputClassName: string;
  iconClassName: string;
  padTop?: boolean;
  /** Tecnologia: o campo ganha sugestões de produto (a busca normal continua valendo). */
  suggestStoreSlug?: string;
}) {
  return (
    <form
      action={action}
      className={`mx-auto flex max-w-container-max items-center gap-2 px-margin-mobile pb-3 md:px-margin-desktop ${padTop ? "pt-3" : ""}`}
      method="get"
      role="search"
    >
      <div className="relative flex-1">
        <Icon className={`pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 ${iconClassName}`} name="search" size={20} />
        {suggestStoreSlug ? (
          <SearchSuggestInput className={inputClassName} defaultValue={searchQuery} storeSlug={suggestStoreSlug} />
        ) : (
          <input aria-label="Buscar produtos" className={inputClassName} defaultValue={searchQuery} name="q" placeholder="Buscar produtos…" type="search" />
        )}
      </div>
      <button
        className="inline-flex min-h-11 flex-shrink-0 items-center justify-center rounded-lg bg-[var(--store-primary)] px-4 font-label text-label-md text-[var(--store-on-primary)]"
        type="submit"
      >
        Buscar
      </button>
    </form>
  );
}
