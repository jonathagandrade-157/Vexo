/**
 * JON-222 etapa 7 — o que o card da vitrine pode oferecer, a partir dos
 * dados públicos já lidos pela listagem (RLS anon: só variantes ativas e
 * estoque delas). Mesmo critério da página do produto: sem linha em
 * product_inventory = estoque não controlado = disponível.
 *
 * Produto com variantes todas inativas: a RLS anon esconde as variantes,
 * mas não as opções (product_options). Sem esta regra o card tratava o
 * produto como simples e mostrava "Adicionar", e o banco recusava (produto
 * com variante cadastrada exige a escolha). Com opções e nenhuma variante
 * ativa visível, o card mostra "Esgotado".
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
  /**
   * Produto simples com 1 a 3 unidades: o card mostra "Últimas N". Acima disso o número não sai do servidor,
   * e produto com variantes não tem número único (o estado honesto fica na página do produto).
   */
  lastUnits?: number;
}

/** Até quantas unidades o card avisa "Últimas N". */
export const LAST_UNITS_LIMIT = 3;

function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

export function cardAvailability(
  inventory: CardStockRow | CardStockRow[] | null | undefined,
  variants: { id: string } | { id: string }[] | null | undefined,
  options?: { id: string } | { id: string }[] | null,
): CardAvailability {
  const rows = asArray(inventory);
  const activeVariants = asArray(variants);
  if (activeVariants.length === 0 && asArray(options).length > 0) return { hasVariants: true, inStock: false };
  if (activeVariants.length > 0) {
    const inStock = activeVariants.some((variant) => {
      const row = rows.find((r) => r.variant_id === variant.id);
      return !row || row.stock_quantity > 0;
    });
    return { hasVariants: true, inStock };
  }
  const own = rows.find((r) => r.variant_id === null);
  if (own && own.stock_quantity > 0 && own.stock_quantity <= LAST_UNITS_LIMIT) {
    return { hasVariants: false, inStock: true, lastUnits: own.stock_quantity };
  }
  return { hasVariants: false, inStock: !own || own.stock_quantity > 0 };
}
