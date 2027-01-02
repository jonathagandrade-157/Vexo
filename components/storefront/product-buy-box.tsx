"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { AddToCartButton } from "@/components/storefront/add-to-cart-button";
import { effectivePrice } from "@/features/cart/pricing";
import { formatPrice } from "@/features/products/format-price";
import { promotionSavings } from "@/features/storefront/product-page";
import type { ReactNode } from "react";
import type { PublicProductOption, PublicProductVariant } from "@/features/storefront/product-variants";
import { isSizeOption, optionUsesSwatches, swatchColorFor, type OptionStyle } from "@/features/storefront/templates/model-style";
import {
  isSelectionComplete,
  missingOptionNames,
  resolveAddToCartOutcome,
  resolveSelectedVariant,
  soldOutValueIds,
  unavailableValueIds,
} from "@/features/storefront/variant-selection";

/**
 * JON-222 ordem visual 3 — compra na página do produto: preço (com o valor
 * economizado só quando há promoção real), opções (esgotada riscada e não
 * desativada só quando esgotada em todas as combinações; esgotada só na
 * combinação atual fica riscada e clicável), quantidade ao lado do botão e, no celular, uma barra de compra
 * fixa que só aparece quando o botão principal sai da tela por cima.
 *
 * Substitui o antigo ProductVariantSelector: produto sem opções passa por aqui
 * também, com a mesma regra de preço (`effectivePrice`) e o mesmo formulário
 * (`AddToCartButton`). A barra envia o MESMO formulário pelo atributo `form`;
 * o servidor continua revalidando produto, variante, preço e estoque.
 */
export function ProductBuyBox({
  productId,
  productName,
  storeSlug,
  product,
  options,
  variants,
  centered = false,
  optionStyle = "default",
  afterPrice,
  initialSelection,
}: {
  productId: string;
  productName: string;
  storeSlug: string;
  product: { price: number; promotional_price: number | null; inStock: boolean };
  options: PublicProductOption[];
  variants: PublicProductVariant[];
  /** JON-222 visual 3 (Premium): preço e opções centralizados. */
  centered?: boolean;
  /** JON-266 C — tamanho em destaque (moda/editorial) ou amostras de cor (commerce/beleza). */
  optionStyle?: OptionStyle;
  /** JON-266 C — bloco logo abaixo do preço (tecnologia: pagamento, garantia). Renderizado no servidor e só passado aqui. */
  afterPrice?: ReactNode;
  /** R-1 — valores já escolhidos ao abrir (link de uma variação vindo do catálogo do Google/Meta). */
  initialSelection?: Record<string, string>;
}) {
  const [selected, setSelected] = useState<Record<string, string>>(() => initialSelection ?? {});
  const formId = useId();
  const sortedOptions = useMemo(
    () => [...options].sort((a, b) => a.position - b.position).map((o) => ({ ...o, values: [...o.values].sort((a, b) => a.position - b.position) })),
    [options],
  );
  const hasOptions = sortedOptions.length > 0;

  const selectedValueIds = sortedOptions.map((option) => selected[option.id]).filter((id): id is string => id !== undefined);
  const isComplete = isSelectionComplete(sortedOptions.length, selectedValueIds.length);
  const resolvedVariant = useMemo(
    () => (isComplete ? resolveSelectedVariant(selectedValueIds, variants) : null),
    [isComplete, selectedValueIds, variants],
  );
  const soldOut = useMemo(() => soldOutValueIds(sortedOptions, variants, selected), [sortedOptions, variants, selected]);
  const unavailable = useMemo(() => unavailableValueIds(sortedOptions, variants), [sortedOptions, variants]);

  // Preço: sempre via effectivePrice (features/cart/pricing.ts). A variante resolvida prevalece.
  const priceSource = resolvedVariant ? { price: resolvedVariant.price, promotional_price: resolvedVariant.promotionalPrice } : null;
  const displayPrice = priceSource ?? product;
  const effective = effectivePrice(product, priceSource);
  const savings = promotionSavings(displayPrice.price, displayPrice.promotional_price);

  const outcome = hasOptions
    ? resolveAddToCartOutcome({ isComplete, missingOptionNames: missingOptionNames(sortedOptions, selected), resolvedVariant })
    : { disabled: false, disabledLabel: undefined, inStock: product.inStock };

  const selectionText = sortedOptions
    .map((option) => option.values.find((value) => value.id === selected[option.id])?.value)
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="flex w-full scroll-mt-28 flex-col gap-4" data-testid="product-buy-box" id="comprar">
      <div className={`flex flex-wrap items-baseline gap-x-3 gap-y-1 ${centered ? "justify-center" : ""}`}>
        <span className="font-headline text-headline-md text-on-surface" data-testid="product-price">
          {formatPrice(effective)}
        </span>
        {displayPrice.promotional_price !== null ? (
          <span className="font-body text-body-lg text-on-surface-variant line-through">
            <span className="sr-only">Preço sem desconto: </span>
            {formatPrice(displayPrice.price)}
          </span>
        ) : null}
        {savings ? (
          <span className="font-body text-body-sm font-semibold text-[var(--store-primary-text)]" data-testid="product-savings">
            Economize {formatPrice(savings.amount)} ({savings.percent}%)
          </span>
        ) : null}
      </div>
      {/* No celular o botão de comprar precisa caber na primeira tela: o bloco desce para logo abaixo dele; do tablet para cima fica colado ao preço. */}
      {afterPrice ? <div className="max-md:order-last">{afterPrice}</div> : null}

      {sortedOptions.map((option) => {
        const emphasized = optionStyle === "size-emphasis" && isSizeOption(option.name);
        const swatches = optionStyle === "swatch" && optionUsesSwatches(option.name, option.values.map((value) => value.value));
        const base = emphasized ? "min-h-12 min-w-12 justify-center px-5 py-2.5 font-label text-label-md" : "min-h-11 px-4 py-2 font-label text-label-sm";
        return (
        <fieldset className="flex min-w-0 flex-col gap-2" data-option-style={emphasized ? "size-emphasis" : swatches ? "swatch" : "default"} key={option.id}>
          <legend className={`mb-2 font-label ${emphasized ? "text-label-md text-on-surface" : "text-label-md text-on-surface-variant"} ${centered ? "w-full text-center" : ""}`}>{option.name}</legend>
          <div className={`flex flex-wrap ${emphasized ? "gap-3" : "gap-2"} ${centered ? "justify-center" : ""}`}>
            {option.values.map((value) => {
              const isSelected = selected[option.id] === value.id;
              const isUnavailable = unavailable.has(value.id);
              const isSoldOut = isUnavailable || soldOut.has(value.id);
              const swatchColor = swatches ? swatchColorFor(value.value) : null;
              return (
                <button
                  aria-label={isUnavailable ? `${value.value} (esgotado)` : isSoldOut ? `${value.value} (esgotado nesta combinação)` : undefined}
                  aria-pressed={isSelected}
                  className={
                    `inline-flex items-center gap-2 rounded-lg ${base} ` +
                    (isUnavailable
                      ? "cursor-not-allowed border border-dashed border-outline-variant/60 text-on-surface-variant line-through"
                      : isSoldOut && isSelected
                        ? "border border-dashed border-[var(--store-primary)] text-on-surface line-through"
                        : isSoldOut
                          ? "border border-dashed border-outline-variant/60 text-on-surface-variant line-through transition-colors hover:border-[var(--store-primary)]/50"
                          : isSelected
                            ? "border border-[var(--store-primary)] bg-[var(--store-primary)] text-[var(--store-on-primary)]"
                            : "border border-outline-variant/50 text-on-surface transition-colors hover:border-[var(--store-primary)]/50")
                  }
                  data-sold-out={isUnavailable ? "all" : isSoldOut ? "combination" : undefined}
                  disabled={isUnavailable}
                  key={value.id}
                  onClick={() => setSelected((prev) => ({ ...prev, [option.id]: value.id }))}
                  type="button"
                >
                  {swatchColor ? (
                    // Amostra decorativa: o nome da cor continua escrito no botão (leitor de tela e contraste).
                    <span aria-hidden className="h-4 w-4 shrink-0 rounded-full border border-outline-variant" data-testid="option-swatch" style={{ backgroundColor: swatchColor }} />
                  ) : null}
                  {value.value}
                </button>
              );
            })}
          </div>
        </fieldset>
        );
      })}

      {resolvedVariant?.sku ? <p className="font-body text-body-sm text-on-surface-variant">SKU: {resolvedVariant.sku}</p> : null}

      <MobileBuyBar
        disabled={outcome.disabled || !outcome.inStock}
        disabledLabel={!outcome.inStock ? "Indisponível" : hasOptions ? "Escolher opções" : "Indisponível"}
        formId={formId}
        price={formatPrice(effective)}
        selectionKey={selectedValueIds.join(",")}
        title={selectionText || productName}
      >
        {(onResult) => (
          <AddToCartButton
            disabled={outcome.disabled}
            disabledLabel={outcome.disabledLabel}
            formId={formId}
            inStock={outcome.inStock}
            onResult={onResult}
            productId={productId}
            storeSlug={storeSlug}
            variantId={resolvedVariant?.id}
          />
        )}
      </MobileBuyBar>
    </div>
  );
}

/**
 * Barra fixa no rodapé do celular. Só existe enquanto o botão principal está
 * acima da tela (o comprador rolou para baixo dele): antes de chegar ao botão,
 * ela não aparece. Enquanto aparece, a página ganha recuo inferior e
 * `scroll-padding-bottom` do mesmo tamanho, para a barra não cobrir o fim do
 * conteúdo nem o elemento em foco.
 */
function MobileBuyBar({
  formId,
  title,
  price,
  disabled,
  disabledLabel,
  selectionKey,
  children,
}: {
  formId: string;
  /** A mensagem do último envio só vale para a seleção em que foi feito. */
  selectionKey: string;
  title: string;
  price: string;
  disabled: boolean;
  disabledLabel: string;
  children: (onResult: (state: { status: string; message?: string }) => void) => React.ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [message, setMessage] = useState<{ status: string; message?: string } | null>(null);
  const onResult = useCallback((state: { status: string; message?: string }) => setMessage(state), []);
  // Trocar de opção apaga o "adicionado" da variante anterior (ajuste de estado na renderização, sem efeito).
  const [messageKey, setMessageKey] = useState(selectionKey);
  if (messageKey !== selectionKey) {
    setMessageKey(selectionKey);
    setMessage(null);
  }

  useEffect(() => {
    const target = anchor.current;
    if (!target) return;
    const media = window.matchMedia("(min-width: 768px)");
    // A área observada se estende muito para baixo: "na área" = o botão ainda não saiu da tela por cima.
    // Sem isso, um botão que começa abaixo da primeira tela e é pulado de uma vez (tecla End, link de
    // âncora, rolagem rápida) nunca cruza a borda da tela e a barra não aparecia.
    const observer = new IntersectionObserver(
      ([entry]) => {
        setVisible(!media.matches && !entry!.isIntersecting && entry!.boundingClientRect.bottom < 0);
      },
      { rootMargin: "0px 0px 100000px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = bar.current;
    if (!visible || !element) return;
    const body = document.body.style;
    const root = document.documentElement.style;
    const apply = () => {
      const height = `${element.offsetHeight}px`;
      body.paddingBottom = height;
      root.scrollPaddingBottom = height;
    };
    apply();
    // A mensagem do envio faz a barra crescer: o recuo acompanha.
    const resize = new ResizeObserver(apply);
    resize.observe(element);
    return () => {
      resize.disconnect();
      body.paddingBottom = "";
      root.scrollPaddingBottom = "";
    };
  }, [visible]);

  return (
    <>
      <div ref={anchor}>{children(onResult)}</div>
      {visible ? (
        <div
          aria-label="Compra rápida"
          className="fixed inset-x-0 bottom-0 z-40 border-t border-outline-variant/40 bg-surface px-margin-mobile py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.08)] md:hidden"
          data-testid="product-buy-bar"
          ref={bar}
          role="region"
        >
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate font-body text-body-sm text-on-surface-variant">{title}</p>
              <p className="font-label text-label-lg text-on-surface">{price}</p>
            </div>
            {disabled ? (
              <a
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-outline-variant/60 px-4 font-label text-label-md text-on-surface"
                href="#comprar"
              >
                {disabledLabel}
              </a>
            ) : (
              <button
                className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--store-primary)] px-4 font-label text-label-md text-[var(--store-on-primary)]"
                form={formId}
                type="submit"
              >
                Adicionar
              </button>
            )}
          </div>
          {message?.message ? (
            <p className={`mt-1 font-body text-body-sm ${message.status === "error" ? "text-error" : "text-[var(--store-primary-text)]"}`} data-testid="product-buy-bar-message">
              {message.message}
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
