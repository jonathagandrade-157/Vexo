/**
 * JON-222 etapa 7 — o que o card da vitrine pode oferecer, a partir dos
 * dados públicos já lidos pela listagem (RLS anon: só variantes ativas e
 * estoque delas). Mesmo critério da página do produto: sem linha em
 * product_inventory = estoque não controlado = disponível.
 */
export interface CardStockRow {
  stock_quantity: number;
  variant_id: string | null;
}

export interface CardAvailability {
  /** Produto com variantes exige escolher a opção na página do produto. */
  hasVariants: boolean;
  /** Simples: a linha do produto. Com variantes: ao menos uma variante ativa disponível. */
  inStock: boolean;
}

function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

export function cardAvailability(
  inventory: CardStockRow | CardStockRow[] | null | undefined,
  variants: { id: string } | { id: string }[] | null | undefined,
): CardAvailability {
  const rows = asArray(inventory);
  const activeVariants = asArray(variants);
  if (activeVariants.length > 0) {
    const inStock = activeVariants.some((variant) => {
      const row = rows.find((r) => r.variant_id === variant.id);
      return !row || row.stock_quantity > 0;
    });
    return { hasVariants: true, inStock };
  }
  const own = rows.find((r) => r.variant_id === null);
  return { hasVariants: false, inStock: !own || own.stock_quantity > 0 };
}
