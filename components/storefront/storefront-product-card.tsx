import Image from "next/image";
import Link from "next/link";

import type { StorefrontTemplate } from "@/features/settings/appearance-schema";
import type { PublicProductSummary } from "@/features/storefront/catalog";
import { formatPrice } from "@/features/products/format-price";
import { getProductImagePublicUrl } from "@/features/products/image-storage";

import { QuickAddButton } from "./quick-add-button";
import { IconCore as Icon } from "@/components/ui/icon-core";

interface CardVariantStyle {
  aspect: string;
  frame: string;
  imageGap: string;
  category: string;
  name: string;
  price: string;
  strike: string;
  badge: string | null;
  /** Ação do card (JON-222 etapa 7): alvo de toque de 44 px, contraste nos temas claro e escuro. */
  action: string;
  muted: string;
  /** JON-222 visual 4 — estrutura própria dos modelos novos (os 5 antigos usam os padrões). */
  link?: string;
  media?: string;
  body?: string;
  nameSize?: string;
  /** Tecnologia: linha "Em estoque"/"Esgotado" e desconto calculado do preço real. */
  availability?: boolean;
  discount?: boolean;
  /** Mercado: escolher a quantidade no próprio card. */
  quantity?: boolean;
  /** Texto "Sem foto" sobre o quadro do modelo, com contraste AA nos quadros claros e no escuro. */
  empty: string;
}

/**
 * Sprint 1 — Fase B2 §6. UM `StorefrontProductCard` reaproveitado pelos 5
 * templates — preço, link do produto e imagem são exatamente a mesma
 * lógica de sempre (nunca duplicados); só a apresentação (aspecto,
 * espaçamento, tipografia, badge de promoção) muda por `variant`. Nunca
 * um badge "Novo" (dado fictício, sem coluna correspondente) — só
 * "OFERTA" quando `promotional_price` realmente existe.
 */
const VARIANT_STYLES: Record<StorefrontTemplate, CardVariantStyle> = {
  commerce: {
    empty: "text-neutral-600",
    aspect: "aspect-[4/5]",
    frame: "rounded-xl border border-neutral-200 bg-neutral-50 group-hover:border-[var(--store-primary)]/40",
    imageGap: "mb-4",
    category: "text-neutral-500",
    name: "text-neutral-900 group-hover:text-[var(--store-primary-text)]",
    price: "text-neutral-900",
    strike: "text-neutral-500",
    badge: "bg-[var(--store-primary)] text-[var(--store-on-primary)]",
    action: "bg-[var(--store-primary)] text-[var(--store-on-primary)] hover:opacity-90",
    muted: "bg-neutral-100 text-neutral-500",
  },
  premium: {
    empty: "text-neutral-600",
    aspect: "aspect-[3/4]",
    frame: "border border-transparent bg-neutral-100",
    imageGap: "mb-6",
    category: "text-neutral-500",
    name: "text-neutral-900 font-medium",
    price: "text-neutral-700",
    strike: "text-neutral-500",
    badge: null,
    action: "bg-neutral-900 text-white hover:bg-neutral-700",
    muted: "bg-neutral-100 text-neutral-500",
  },
  minimal: {
    empty: "text-neutral-600",
    aspect: "aspect-square",
    frame: "bg-neutral-50",
    imageGap: "mb-3",
    category: "text-neutral-500",
    name: "text-neutral-900",
    price: "text-neutral-700",
    strike: "text-neutral-500",
    badge: null,
    action: "border border-neutral-900 text-neutral-900 hover:bg-neutral-900 hover:text-white",
    muted: "border border-neutral-200 text-neutral-500",
  },
  editorial: {
    empty: "text-neutral-600",
    aspect: "aspect-[3/4]",
    frame: "bg-neutral-100",
    imageGap: "mb-6",
    category: "text-neutral-600 text-[11px]",
    name: "font-display text-neutral-900 italic",
    price: "text-neutral-800",
    strike: "text-neutral-500",
    badge: null,
    action: "bg-neutral-900 text-white hover:bg-neutral-700",
    muted: "bg-neutral-100 text-neutral-500",
  },
  fashion: {
    empty: "text-white/70",
    aspect: "aspect-[3/4]",
    frame: "border border-white/10 bg-neutral-900 group-hover:border-[var(--store-primary)]/50",
    imageGap: "mb-5",
    category: "text-white/50",
    name: "text-white  tracking-tight group-hover:text-[var(--store-primary-text)]",
    price: "text-[var(--store-primary-text)]",
    strike: "text-white/60",
    badge: "bg-[var(--store-primary)] text-[var(--store-on-primary)]",
    action: "bg-[var(--store-primary)] text-[var(--store-on-primary)] hover:opacity-90",
    muted: "border border-white/20 text-white/60",
  },
  // Mercado: card compacto, foto pequena, preço forte e quantidade no card.
  mercado: {
    empty: "text-neutral-600",
    aspect: "aspect-square",
    frame: "rounded-lg border border-neutral-200 bg-white",
    imageGap: "mb-2",
    category: "text-neutral-500",
    name: "text-neutral-900",
    nameSize: "text-[14px] leading-snug sm:text-[15px]",
    price: "text-neutral-900 font-bold text-[16px]",
    strike: "text-neutral-500",
    badge: "bg-[var(--store-primary)] text-[var(--store-on-primary)]",
    action: "bg-[var(--store-primary)] text-[var(--store-on-primary)] hover:opacity-90",
    muted: "bg-neutral-100 text-neutral-600",
    quantity: true,
  },
  // Tecnologia: no celular a foto fica ao lado das informações (card horizontal); no computador, grade densa.
  tecnologia: {
    empty: "text-neutral-600",
    aspect: "aspect-square md:aspect-[4/3]",
    frame: "rounded-lg border border-neutral-200 bg-white",
    imageGap: "md:mb-3",
    category: "text-neutral-500",
    name: "text-neutral-900",
    nameSize: "text-[15px] leading-snug",
    price: "text-neutral-900 font-bold text-[20px] leading-tight",
    strike: "text-neutral-500",
    badge: null,
    action: "bg-[var(--store-primary)] text-[var(--store-on-primary)] hover:opacity-90",
    muted: "bg-neutral-100 text-neutral-600",
    link: "flex min-w-0 flex-grow flex-row gap-3 md:flex-col md:gap-0",
    media: "w-28 shrink-0 self-start sm:w-32 md:w-full",
    availability: true,
    discount: true,
  },
  // Beleza: foto alta e texto leve; o card vive nas fileiras que deslizam.
  beleza: {
    empty: "text-neutral-600",
    aspect: "aspect-[4/5]",
    frame: "rounded-xl bg-neutral-100",
    imageGap: "mb-3",
    category: "text-neutral-500",
    name: "text-neutral-900",
    price: "text-neutral-800",
    strike: "text-neutral-500",
    badge: "bg-white text-neutral-900",
    action: "border border-neutral-900 text-neutral-900 hover:bg-neutral-900 hover:text-white",
    muted: "border border-neutral-200 text-neutral-600",
  },
};

function discountPercent(price: number, promotionalPrice: number | null): number | null {
  if (promotionalPrice === null || price <= 0 || promotionalPrice >= price) return null;
  const percent = Math.round((1 - promotionalPrice / price) * 100);
  return percent > 0 ? percent : null;
}

const ACTION_BASE =
  "flex min-h-11 w-full items-center justify-center rounded-lg px-3 py-2 text-center font-label text-label-md transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--store-primary)]";

/**
 * JON-222 etapa 7 (referência Vercel Commerce). Abrir o produto (foto e
 * nome) e a ação ficam separados: produto simples disponível → "Adicionar"
 * (1 unidade, mesma Action da página do produto); com variantes →
 * "Escolher opções" na página do produto, onde a opção é obrigatória;
 * esgotado → "Esgotado", sem compra. Sem foto mostra o aviso; nome longo
 * fica em 2 linhas com o nome completo no título.
 */
export function StorefrontProductCard({
  product,
  storeSlug,
  variant = "commerce",
}: {
  product: PublicProductSummary;
  storeSlug: string;
  variant?: StorefrontTemplate;
}) {
  const { promotional_price: promotionalPrice } = product;
  const style = VARIANT_STYLES[variant] ?? VARIANT_STYLES.commerce;
  const href = `/loja/${storeSlug}/produto/${product.slug}`;
  const state = !product.inStock ? "sold_out" : product.hasVariants ? "options" : "add";
  const discount = discountPercent(product.price, promotionalPrice);

  return (
    <article className="group flex min-w-0 flex-col" data-state={state} data-testid="storefront-card">
      <Link className={style.link ?? "flex min-w-0 flex-grow flex-col"} href={href}>
        <div className={`relative overflow-hidden transition-colors ${style.aspect} ${style.frame} ${style.imageGap} ${style.media ?? ""}`} data-testid="storefront-card-media">
          {product.main_image ? (
            <Image
              alt={product.name}
              className={`object-cover ${state === "sold_out" ? "opacity-60" : ""}`}
              fill
              sizes="(min-width: 1280px) 22vw, (min-width: 640px) 45vw, 90vw"
              src={getProductImagePublicUrl(product.main_image)}
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-1" data-testid="storefront-card-no-image">
              <Icon name="image" size={40} className="text-neutral-300" />
              <span className={`font-label text-label-sm ${style.empty}`}>Sem foto</span>
            </div>
          )}
          {product.second_image && state !== "sold_out" ? (
            // Só com mouse (hover: hover): no celular a segunda foto nunca aparece nem cobre a capa. Decorativa para leitor de tela.
            <Image
              alt=""
              aria-hidden
              className="object-cover opacity-0 transition-opacity [@media(hover:hover)]:group-hover:opacity-100"
              data-testid="storefront-card-second-image"
              fill
              sizes="(min-width: 1280px) 22vw, (min-width: 640px) 45vw, 90vw"
              src={getProductImagePublicUrl(product.second_image)}
            />
          ) : null}
          {state === "sold_out" ? (
            <span className="absolute left-2 top-2 rounded-full bg-neutral-900/80 px-2 py-0.5 font-label text-label-sm text-white">
              Esgotado
            </span>
          ) : promotionalPrice !== null && style.badge ? (
            <span className={`absolute left-2 top-2 rounded-full px-2 py-0.5 font-label text-label-sm  ${style.badge}`}>
              Oferta
            </span>
          ) : null}
        </div>
        <div className={style.body ?? "flex min-w-0 flex-grow flex-col"}>
        {product.category ? (
          <span className={`mb-1 truncate font-label text-label-sm   ${style.category}`}>
            {product.category.name}
          </span>
        ) : null}
        <h3
          className={`mb-2 line-clamp-2 font-headline transition-colors [overflow-wrap:anywhere] ${style.nameSize ?? "text-[16px] leading-tight sm:text-[18px]"} ${style.name}`}
          title={product.name}
        >
          {product.name}
        </h3>
        <div className="mt-auto flex flex-wrap items-center gap-x-2" data-testid="storefront-card-price">
          {promotionalPrice !== null ? (
            <>
              <span className={`font-label text-label-md ${style.price}`}>{formatPrice(promotionalPrice)}</span>
              <span className={`font-body text-body-sm line-through ${style.strike}`}>{formatPrice(product.price)}</span>
            </>
          ) : (
            <span className={`font-label text-label-md ${style.price}`}>{formatPrice(product.price)}</span>
          )}
          {style.discount && discount !== null ? (
            <span className="rounded bg-[var(--store-primary)] px-1.5 py-0.5 font-label text-label-sm text-[var(--store-on-primary)]">−{discount}%</span>
          ) : null}
        </div>
        {state === "add" && product.lastUnits !== undefined ? (
          <span className={`mt-1 font-label text-label-sm ${style.category}`} data-testid="storefront-card-last-units">
            {product.lastUnits === 1 ? "Última unidade" : `Últimas ${product.lastUnits} unidades`}
          </span>
        ) : null}
        {style.availability ? (
          <span
            className={`mt-1 flex items-center gap-1 font-label text-label-sm ${state === "sold_out" ? "text-neutral-600" : "text-success"}`}
            data-testid="storefront-card-availability"
          >
            <Icon name={state === "sold_out" ? "block" : "check_circle"} size={16} />
            {state === "sold_out" ? "Esgotado" : "Em estoque"}
          </span>
        ) : null}
        </div>
      </Link>
      <div className="mt-3">
        {state === "add" ? (
          <QuickAddButton
            className={`${ACTION_BASE} ${style.action}`}
            productId={product.id}
            productName={product.name}
            storeSlug={storeSlug}
            withQuantity={style.quantity}
          />
        ) : state === "options" ? (
          <Link aria-label={`Escolher opções de ${product.name}`} className={`${ACTION_BASE} ${style.action}`} href={href}>
            Escolher opções
          </Link>
        ) : (
          <button aria-label={`${product.name} esgotado`} className={`${ACTION_BASE} cursor-not-allowed ${style.muted}`} disabled type="button">
            Esgotado
          </button>
        )}
      </div>
    </article>
  );
}
