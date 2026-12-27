/**
 * JON-222 ordem visual 2 (C) — resumo recolhido do topo do checkout no
 * celular. Só a contagem de itens tem regra própria; total e rótulo
 * ("Total" ou "Total sem frete") vêm da mesma conta que alimenta o resumo
 * completo do fim (`checkoutShippingSummary`), nunca de uma segunda conta.
 */
export function checkoutItemCount(items: ReadonlyArray<{ quantity: number }>): number {
  return items.reduce((sum, item) => sum + item.quantity, 0);
}

export function itemCountLabel(count: number): string {
  return count === 1 ? "1 item" : `${count} itens`;
}
