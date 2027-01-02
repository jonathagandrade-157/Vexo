import Image from "next/image";
import type { ReactNode } from "react";

import { formatPrice } from "@/features/products/format-price";
import { getProductImagePublicUrl } from "@/features/products/image-storage";
import { IconCore as Icon } from "@/components/ui/icon-core";

export interface OrderSummaryLine {
  name: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  /** D20.5 — rótulo da variante comprada (ex.: "Preto / M"), quando o item é de uma variante. */
  variantLabel?: string | null;
  /** D20.5 (correção MEDIUM-2 da revisão independente) — identidade da variante, usada só para a key da lista abaixo: duas variantes do MESMO produto podem ter nome/quantidade/preço iguais (ex.: mesma camiseta, cores diferentes, mesmo preço), o que colidiria numa key baseada só em name+quantity+unitPrice. */
  variantId?: string | null;
  /** JON-222 visual 2 — `products.main_image` que o carrinho já lê; só o checkout mostra miniatura (`showThumbnails`). */
  imagePath?: string | null;
}

/**
 * D20.5 (correção MEDIUM-2) — key estável por linha: variantId quando o
 * item é de variante (identidade única, nunca colide entre variantes
 * diferentes do mesmo produto); fallback para name+quantity+unitPrice
 * quando não há variante — permanece seguro nesse caso porque um mesmo
 * pedido nunca tem dois order_items de produto SIMPLES para o mesmo
 * produto (cart_items força no máximo 1 linha por produto sem variante).
 */
export function orderSummaryLineKey(item: OrderSummaryLine): string {
  return item.variantId ?? `${item.name}-${item.quantity}-${item.unitPrice}`;
}

/**
 * Miniatura da linha. O nome do produto está escrito ao lado, então a foto
 * é decorativa (`alt=""`): leitor de tela não lê o nome duas vezes. Produto
 * sem foto ganha o mesmo ícone substituto do carrinho.
 */
function OrderSummaryThumb({ imagePath }: { imagePath: string | null | undefined }) {
  return (
    <div className="relative h-12 w-12 flex-shrink-0 overflow-hidden rounded-lg border border-outline-variant/20 bg-surface-container" data-testid="order-summary-thumb">
      {imagePath ? (
        <Image alt="" className="object-cover" fill sizes="48px" src={getProductImagePublicUrl(imagePath)} />
      ) : (
        <div className="flex h-full w-full items-center justify-center" data-testid="order-summary-thumb-empty">
          <Icon name="image" size={22} className="text-outline" />
        </div>
      )}
    </div>
  );
}

/** Lista de itens do resumo — usada pelo resumo completo e pelo resumo recolhido do topo do checkout no celular. */
export function OrderSummaryItems({ items, showThumbnails = false }: { items: OrderSummaryLine[]; showThumbnails?: boolean }) {
  return (
    <ul className="flex flex-col gap-3">
      {items.map((item) => (
        <li className="flex items-start justify-between gap-3" key={orderSummaryLineKey(item)}>
          <div className="flex min-w-0 items-start gap-3">
            {showThumbnails ? <OrderSummaryThumb imagePath={item.imagePath} /> : null}
            <div className="min-w-0">
              <p className="truncate font-body text-body-sm text-on-surface">{item.name}</p>
              {item.variantLabel ? <p className="truncate font-body text-body-sm text-on-surface-variant">{item.variantLabel}</p> : null}
              <p className="font-body text-body-sm text-on-surface-variant">
                {item.quantity} × {formatPrice(item.unitPrice)}
              </p>
            </div>
          </div>
          <p className="whitespace-nowrap font-body text-body-sm text-on-surface" data-testid="order-summary-line-price">{formatPrice(item.subtotal)}</p>
        </li>
      ))}
    </ul>
  );
}

/** Reaproveitado pelo checkout (a partir do carrinho ao vivo) e pela confirmação do pedido (a partir do snapshot salvo) — mesma renderização, evita duplicar o cálculo/markup em dois lugares (prompt Etapa 10 §18). */
export function OrderSummary({
  items,
  subtotal,
  shippingTotal,
  discountTotal,
  discountLabel = "Desconto",
  total,
  shippingText,
  totalLabel = "Total",
  showThumbnails = false,
  footer,
}: {
  items: OrderSummaryLine[];
  subtotal: number;
  shippingTotal: number;
  discountTotal: number;
  /** Checkout com cupom: "Desconto (CÓDIGO)". */
  discountLabel?: string;
  total: number;
  /** Texto do frete: no checkout `checkoutShippingSummary`; no pedido gravado `recordedShippingDisplay`. */
  shippingText?: string;
  /** Checkout: "Total sem frete" enquanto o frete não é conhecido. */
  totalLabel?: string;
  /** Checkout: miniatura do produto em cada linha. */
  showThumbnails?: boolean;
  /** Checkout: campo do cupom, dentro do mesmo cartão, depois do total. */
  footer?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6">
      <h2 className="font-headline text-headline-sm text-on-surface">Resumo do pedido</h2>

      <OrderSummaryItems items={items} showThumbnails={showThumbnails} />

      <div className="flex flex-col gap-1.5 border-t border-outline-variant/20 pt-4 font-body text-body-sm text-on-surface-variant">
        <div className="flex items-center justify-between">
          <span>Subtotal</span>
          <span>{formatPrice(subtotal)}</span>
        </div>
        <div className="flex items-center justify-between">
          <span>Frete</span>
          <span data-testid="order-summary-shipping">{shippingText ?? (shippingTotal === 0 ? "Grátis" : formatPrice(shippingTotal))}</span>
        </div>
        {discountTotal > 0 ? (
          <div className="flex items-center justify-between" data-testid="order-summary-discount">
            <span>{discountLabel}</span>
            <span>-{formatPrice(discountTotal)}</span>
          </div>
        ) : null}
        <div className="flex items-center justify-between pt-2 font-label text-label-lg text-on-surface">
          <span data-testid="order-summary-total-label">{totalLabel}</span>
          <span>{formatPrice(total)}</span>
        </div>
      </div>
      {footer ? <div className="border-t border-outline-variant/20 pt-2">{footer}</div> : null}
    </div>
  );
}
