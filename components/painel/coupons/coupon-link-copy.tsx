"use client";

import { useEffect, useId, useState, useTransition } from "react";

import { buildCouponLink, type CouponLinkTarget } from "@/features/coupons/coupon-link";
import { searchCouponLinkProductsAction } from "@/features/coupons/panel-actions";

export interface CouponLinkOption {
  name: string;
  slug: string;
}

type TargetKind = CouponLinkTarget["kind"];

/**
 * "Copiar link" de um cupom: quem abre o link fica com o cupom guardado e
 * chega ao destino escolhido (início, um produto ou uma categoria). O link
 * aparece num campo de leitura, para copiar à mão se a área de transferência
 * não estiver disponível. A lista de produtos traz só os primeiros por nome
 * (`productTotal` diz quantos há); acima disso, a busca alcança o catálogo
 * inteiro. `inactiveReason`: o cupom não dá desconto agora (pausado,
 * encerrado, esgotado ou ainda não começou) e o link avisa antes de copiar.
 */
export function CouponLinkCopy({
  origin,
  storeSlug,
  code,
  products,
  productTotal = products.length,
  categories,
  inactiveReason = null,
  customDomain = false,
}: {
  origin: string;
  storeSlug: string;
  code: string;
  products: CouponLinkOption[];
  productTotal?: number;
  categories: CouponLinkOption[];
  inactiveReason?: string | null;
  /** `origin` é o domínio próprio ativo da loja: o caminho sai sem "/loja/<loja>". */
  customDomain?: boolean;
}) {
  const id = useId();
  const [kind, setKind] = useState<TargetKind>("home");
  const [productSlug, setProductSlug] = useState(products[0]?.slug ?? "");
  const [categorySlug, setCategorySlug] = useState(categories[0]?.slug ?? "");
  const [copied, setCopied] = useState<"idle" | "ok" | "manual">("idle");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<CouponLinkOption[] | null>(null);
  const [searching, startSearch] = useTransition();
  const searchable = productTotal > products.length;

  // Busca no servidor, 300 ms depois da última tecla; vazio volta à lista inicial.
  useEffect(() => {
    const term = query.trim();
    if (!searchable || term === "") return;
    const timer = setTimeout(() => {
      startSearch(async () => {
        const rows = await searchCouponLinkProductsAction(term);
        setFound(rows);
        if (rows[0]) setProductSlug(rows[0].slug);
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [query, searchable]);
  const productOptions = found ?? products;

  const target: CouponLinkTarget =
    kind === "product" && productSlug
      ? { kind: "product", slug: productSlug }
      : kind === "category" && categorySlug
        ? { kind: "category", slug: categorySlug }
        : { kind: "home" };
  const link = buildCouponLink(origin, storeSlug, code, target, { customDomain });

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
        {inactiveReason ? (
          <p
            className="rounded-lg border border-outline-variant/50 bg-surface-container px-3 py-2 font-body text-body-sm text-on-surface"
            data-testid="coupon-link-inactive"
            role="status"
          >
            {inactiveReason} Quem abrir o link agora não recebe desconto.
          </p>
        ) : null}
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
            {searchable ? (
              <>
                <label className="font-label text-label-md text-on-surface" htmlFor={`${id}-product-search`}>
                  Buscar produto
                </label>
                <input
                  autoComplete="off"
                  className={`${selectClass} py-2`}
                  data-testid="coupon-link-product-search"
                  id={`${id}-product-search`}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setCopied("idle");
                    if (event.target.value.trim() === "") {
                      setFound(null);
                      setProductSlug(products[0]?.slug ?? "");
                    }
                  }}
                  placeholder="Nome do produto"
                  type="search"
                  value={query}
                />
                <p className="font-body text-body-sm text-on-surface-variant" data-testid="coupon-link-product-hint" role="status">
                  {searching
                    ? "Buscando…"
                    : found
                      ? found.length === 0
                        ? "Nenhum produto ativo com esse nome."
                        : `${found.length === 20 ? "Os 20 primeiros resultados" : `${found.length} ${found.length === 1 ? "resultado" : "resultados"}`} para a busca.`
                      : `A lista mostra os ${products.length} primeiros de ${productTotal} produtos ativos, por nome. Busque para achar qualquer um.`}
                </p>
              </>
            ) : null}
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
              {productOptions.map((product) => (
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
          {copied === "ok" ? (inactiveReason ? "Link copiado. Ele só dá desconto quando o cupom voltar a valer." : "Link copiado.") : copied === "manual" ? "Não deu para copiar automaticamente. Selecione o link acima e copie." : ""}
        </p>
      </div>
    </details>
  );
}
