/**
 * JON-222 ordem visual 3 — regras puras da página do produto do comprador.
 * Nada aqui inventa dado: valor economizado só com promoção real e caminho
 * só com a categoria que o produto realmente tem.
 */

export interface Savings {
  amount: number;
  percent: number;
}

/** Valor economizado só quando o preço promocional é menor que o preço cheio. */
export function promotionSavings(price: number, promotionalPrice: number | null): Savings | null {
  if (promotionalPrice === null || !(promotionalPrice < price) || price <= 0) return null;
  const amount = Math.round((price - promotionalPrice) * 100) / 100;
  return { amount, percent: Math.round((amount / price) * 100) };
}

export interface BreadcrumbItem {
  name: string;
  /** Ausente no último item (a página atual). */
  href?: string;
}

/** Início > Categoria (se houver) > Produto. A categoria leva à vitrine filtrada. */
export function productBreadcrumb(storeSlug: string, product: { name: string; category: { name: string; slug: string } | null }): BreadcrumbItem[] {
  const home = `/loja/${storeSlug}`;
  return [
    { name: "Início", href: home },
    ...(product.category ? [{ name: product.category.name, href: `${home}?categoria=${encodeURIComponent(product.category.slug)}#produtos` }] : []),
    { name: product.name },
  ];
}
