"use client";

import { useId, useState } from "react";

import { buildCouponLink, type CouponLinkTarget } from "@/features/coupons/coupon-link";

export interface CouponLinkOption {
  name: string;
  slug: string;
}

type TargetKind = CouponLinkTarget["kind"];

/**
 * "Copiar link" de um cupom: quem abre o link fica com o cupom guardado e
 * chega ao destino escolhido (início, um produto ou uma categoria). O link
 * aparece num campo de leitura, para copiar à mão se a área de transferência
 * não estiver disponível.
 */
export function CouponLinkCopy({
  origin,
  storeSlug,
  code,
  products,
  categories,
}: {
  origin: string;
  storeSlug: string;
  code: string;
  products: CouponLinkOption[];
  categories: CouponLinkOption[];
}) {
  const id = useId();
  const [kind, setKind] = useState<TargetKind>("home");
  const [productSlug, setProductSlug] = useState(products[0]?.slug ?? "");
  const [categorySlug, setCategorySlug] = useState(categories[0]?.slug ?? "");
  const [copied, setCopied] = useState<"idle" | "ok" | "manual">("idle");

  const target: CouponLinkTarget =
    kind === "product" && productSlug
      ? { kind: "product", slug: productSlug }
      : kind === "category" && categorySlug
        ? { kind: "category", slug: categorySlug }
        : { kind: "home" };
  const link = buildCouponLink(origin, storeSlug, code, target);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied("ok");
    } catch {
      setCopied("manual");
    }
  }

  const selectClass = "min-h-11 w-full rounded-lg border border-outline-variant/60 bg-surface px-3 font-body text-body-md text-on-surface";

  return (
    <details className="group" data-testid="coupon-link">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 font-label text-label-md text-on-surface [&::-webkit-details-marker]:hidden" data-testid="coupon-link-toggle">
        <span aria-hidden className="material-symbols-outlined text-lg text-on-surface-variant">
          link
        </span>
        Link do cupom
        <span aria-hidden className="material-symbols-outlined ml-auto text-xl text-on-surface-variant transition-transform group-open:rotate-180">
          expand_more
        </span>
      </summary>
      <div className="flex flex-col gap-3 pt-2">
        <p className="font-body text-body-sm text-on-surface-variant">Quem abrir o link fica com o cupom guardado; o desconto entra quando um produto vai para o carrinho.</p>
        <div className="flex flex-col gap-1">
          <label className="font-label text-label-md text-on-surface" htmlFor={`${id}-kind`}>
            Levar para
          </label>
          <select
            className={selectClass}
            data-testid="coupon-link-kind"
            id={`${id}-kind`}
            onChange={(event) => {
              setKind(event.target.value as TargetKind);
              setCopied("idle");
            }}
            value={kind}
          >
            <option value="home">Início da loja</option>
            <option disabled={products.length === 0} value="product">
              Um produto
            </option>
            <option disabled={categories.length === 0} value="category">
              Uma categoria
            </option>
          </select>
        </div>
        {kind === "product" ? (
          <div className="flex flex-col gap-1">
            <label className="font-label text-label-md text-on-surface" htmlFor={`${id}-product`}>
              Produto
            </label>
            <select
              className={selectClass}
              data-testid="coupon-link-product"
              id={`${id}-product`}
              onChange={(event) => {
                setProductSlug(event.target.value);
                setCopied("idle");
              }}
              value={productSlug}
            >
              {products.map((product) => (
                <option key={product.slug} value={product.slug}>
                  {product.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {kind === "category" ? (
          <div className="flex flex-col gap-1">
            <label className="font-label text-label-md text-on-surface" htmlFor={`${id}-category`}>
              Categoria
            </label>
            <select
              className={selectClass}
              data-testid="coupon-link-category"
              id={`${id}-category`}
              onChange={(event) => {
                setCategorySlug(event.target.value);
                setCopied("idle");
              }}
              value={categorySlug}
            >
              {categories.map((category) => (
                <option key={category.slug} value={category.slug}>
                  {category.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor={`${id}-url`}>
            Link do cupom {code}
          </label>
          <input
            className="min-h-11 w-full min-w-0 rounded-lg border border-outline-variant/60 bg-surface-container px-3 font-body text-body-sm text-on-surface"
            data-testid="coupon-link-url"
            id={`${id}-url`}
            onFocus={(event) => event.currentTarget.select()}
            readOnly
            value={link}
          />
          <button
            className="min-h-11 flex-shrink-0 rounded-lg border border-primary px-4 font-label text-label-md text-primary transition-colors hover:bg-primary hover:text-on-primary"
            data-testid="coupon-link-copy"
            onClick={copy}
            type="button"
          >
            Copiar link
          </button>
        </div>
        <p aria-live="polite" className="min-h-5 font-body text-body-sm text-on-surface-variant" data-testid="coupon-link-status">
          {copied === "ok" ? "Link copiado." : copied === "manual" ? "Não deu para copiar automaticamente. Selecione o link acima e copie." : ""}
        </p>
      </div>
    </details>
  );
}
