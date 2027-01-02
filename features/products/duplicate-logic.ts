/**
 * JON-272 parte B — "Duplicar produto": a conta pura do que a cópia leva e do que fica para trás.
 *
 * Sem I/O. A Server Action (`duplicate-actions.ts`) lê o produto de origem, pede o plano aqui e só então grava; o que
 * não está no plano nunca é lido nem gravado (SKU, código de barras, saldo, vínculos com anúncios, números de série, fotos).
 *
 * O que a cópia leva: descrição, categoria, preço (e promocional), peso e medidas, opções com valores e as variações
 * (preço, promocional e se está ativa), mais o custo médio e o aviso de estoque baixo de cada linha de estoque.
 * O que NÃO leva: estoque (cada linha começa em 0), SKU e código de barras (precisam ser únicos, ficam vazios), vínculos com
 * anúncios, números de série e fotos (apagar uma foto remove o arquivo do Storage; dois produtos apontando para o mesmo
 * arquivo quebrariam um ao apagar o outro, e copiar o arquivo duplicaria o custo).
 * A cópia nasce INATIVA ("rascunho"): não aparece na vitrine até a pessoa ativar.
 */

export const COPY_SUFFIX = "(cópia)";
export const PRODUCT_NAME_MAX = 180;
/** Quantas vezes tentar "(cópia)", "(cópia 2)", … quando o nome (e o endereço dele) já existe na loja. */
export const MAX_COPY_ATTEMPTS = 25;

/** "Nome (cópia)", "Nome (cópia 2)", … sempre dentro do limite de 180 caracteres do nome do produto. */
export function copyName(sourceName: string, attempt: number): string {
  const suffix = attempt <= 1 ? COPY_SUFFIX : `(cópia ${attempt})`;
  const room = PRODUCT_NAME_MAX - suffix.length - 1;
  const base = sourceName.trim();
  return `${base.length > room ? base.slice(0, room).trimEnd() : base} ${suffix}`;
}

export interface CopySource {
  product: {
    name: string;
    description: string | null;
    price: number;
    promotional_price: number | null;
    category_id: string | null;
    weight: number | null;
    height: number | null;
    width: number | null;
    length: number | null;
  };
  options: { id: string; name: string; position: number; values: { id: string; value: string; position: number }[] }[];
  variants: { id: string; price: number; promotionalPrice: number | null; isActive: boolean; optionValueIds: string[] }[];
  /** Linhas de estoque do produto de origem: `variantId` nulo = produto simples. */
  inventory: { variantId: string | null; lowStockThreshold: number | null; averageCostCents: number | null }[];
}

export interface CopyPlan {
  product: {
    category_id: string | null;
    description: string | null;
    price: number;
    promotional_price: number | null;
    weight: number | null;
    height: number | null;
    width: number | null;
    length: number | null;
    status: "inactive";
    sku: null;
    barcode: null;
    main_image: null;
  };
  options: { name: string; position: number; values: { sourceId: string; value: string; position: number }[] }[];
  variants: { sourceId: string; price: number; promotional_price: number | null; is_active: boolean; sourceValueIds: string[] }[];
  /** Estoque 0 em toda linha; custo médio e aviso de estoque baixo seguem a linha de origem. `sourceVariantId` nulo = produto simples. */
  inventory: { sourceVariantId: string | null; stock_quantity: 0; low_stock_threshold: number | null; average_cost_cents: number | null }[];
  /** Variações cuja combinação não existe mais nas opções atuais (a tela já as marca para revisão): não dá para copiar. */
  skippedVariantIds: string[];
}

export function buildCopyPlan(source: CopySource): CopyPlan {
  const validValueIds = new Set(source.options.flatMap((option) => option.values.map((value) => value.id)));
  const copyable = source.variants.filter((variant) => variant.optionValueIds.length > 0 && variant.optionValueIds.every((id) => validValueIds.has(id)));
  const skippedVariantIds = source.variants.filter((variant) => !copyable.includes(variant)).map((variant) => variant.id);

  const byVariant = new Map(source.inventory.filter((row) => row.variantId !== null).map((row) => [row.variantId as string, row]));
  const base = source.inventory.find((row) => row.variantId === null);
  const hasVariants = copyable.length > 0;

  const inventory: CopyPlan["inventory"] = hasVariants
    ? copyable.map((variant) => ({
        sourceVariantId: variant.id,
        stock_quantity: 0,
        low_stock_threshold: byVariant.get(variant.id)?.lowStockThreshold ?? null,
        average_cost_cents: byVariant.get(variant.id)?.averageCostCents ?? null,
      }))
    : [{ sourceVariantId: null, stock_quantity: 0, low_stock_threshold: base?.lowStockThreshold ?? null, average_cost_cents: base?.averageCostCents ?? null }];

  return {
    product: {
      category_id: source.product.category_id,
      description: source.product.description,
      price: source.product.price,
      promotional_price: source.product.promotional_price,
      weight: source.product.weight,
      height: source.product.height,
      width: source.product.width,
      length: source.product.length,
      status: "inactive",
      sku: null,
      barcode: null,
      main_image: null,
    },
    options: source.options
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((option) => ({
        name: option.name,
        position: option.position,
        values: option.values
          .slice()
          .sort((a, b) => a.position - b.position)
          .map((value) => ({ sourceId: value.id, value: value.value, position: value.position })),
      })),
    variants: copyable.map((variant) => ({
      sourceId: variant.id,
      price: variant.price,
      promotional_price: variant.promotionalPrice,
      is_active: variant.isActive,
      sourceValueIds: variant.optionValueIds,
    })),
    inventory,
    skippedVariantIds,
  };
}

/** Troca os ids dos valores de origem pelos da cópia e devolve na forma canônica que o banco exige (ordenada, sem repetição); `null` se algum não tem par. */
export function remapOptionValueIds(sourceIds: readonly string[], idMap: ReadonlyMap<string, string>): string[] | null {
  const mapped: string[] = [];
  for (const id of sourceIds) {
    const next = idMap.get(id);
    if (!next) return null;
    mapped.push(next);
  }
  return [...new Set(mapped)].sort();
}
