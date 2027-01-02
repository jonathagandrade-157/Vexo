/**
 * "Produto ativo sem estoque": está à venda, tem estoque controlado e a soma
 * das linhas de estoque (produto e variações) chegou a zero. Sem linha de
 * estoque = estoque não controlado, nunca "sem estoque". A lista filtrada
 * (`/painel/produtos?filtro=sem-estoque`) e o número do painel usam esta
 * mesma regra.
 */
export const OUT_OF_STOCK_FILTER = "sem-estoque";
export const OUT_OF_STOCK_HREF = `/painel/produtos?filtro=${OUT_OF_STOCK_FILTER}`;

export function isActiveWithoutStock(product: { status: string; inventory: ReadonlyArray<{ stock_quantity: number }> }): boolean {
  return product.status === "active" && product.inventory.length > 0 && product.inventory.reduce((sum, i) => sum + i.stock_quantity, 0) <= 0;
}
