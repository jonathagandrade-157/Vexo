import { z } from "zod";

/**
 * PDV de balcão — validação, valores em centavos e mensagens. Sem
 * dependência de servidor: usado pela tela (cálculo do total e do troco
 * enquanto o operador digita) e pelas Server Actions (validação antes da
 * RPC). O banco recalcula preço e total e é a autoridade final.
 */

export const POS_PAYMENT_METHODS = ["cash", "pix", "card"] as const;
export type PosPaymentMethod = (typeof POS_PAYMENT_METHODS)[number];

export const POS_PAYMENT_LABELS: Record<PosPaymentMethod, string> = {
  cash: "Dinheiro",
  pix: "Pix",
  card: "Cartão",
};

export const POS_MAX_ITEMS = 100;
export const POS_MAX_QUANTITY = 999;
const MAX_AMOUNT_CENTS = 100_000_000; // R$ 1.000.000,00

/**
 * Converte o que o operador digita ("100", "100,5", "1.234,56", "80.00")
 * em centavos. Devolve null para texto inválido, negativo ou com mais de
 * duas casas decimais.
 */
export function parseMoneyToCents(input: string): number | null {
  const raw = input.trim().replace(/^R\$\s*/i, "");
  if (raw === "") return null;
  let normalized: string;
  if (raw.includes(",")) {
    // Formato brasileiro: ponto de milhar, vírgula decimal.
    if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+(,\d{1,2})?$/.test(raw)) return null;
    normalized = raw.replace(/\./g, "").replace(",", ".");
  } else {
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) return null;
    normalized = raw;
  }
  const [whole, fraction = ""] = normalized.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents > MAX_AMOUNT_CENTS) return null;
  return cents;
}

/** Valor monetário vindo do banco (numeric como string ou número) em centavos. */
export function toCents(value: number | string): number {
  return Math.round(Number(value) * 100);
}

export function centsToAmount(cents: number): number {
  return cents / 100;
}

export function formatCents(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Diferença do fechamento (contado − esperado) em palavras. */
export function describeCashDifference(differenceCents: number): string {
  if (differenceCents === 0) return "Sem diferença";
  return differenceCents > 0 ? `Sobra de ${formatCents(differenceCents)}` : `Falta de ${formatCents(-differenceCents)}`;
}

export interface PosCartLine {
  productId: string;
  variantId: string | null;
  productName: string;
  variantLabel: string | null;
  sku: string | null;
  unitPriceCents: number;
  /** null = estoque não controlado para este item. */
  stockQuantity: number | null;
  quantity: number;
  /** JON-196: exige um número de série por unidade vendida. */
  trackSerial?: boolean;
}

export function lineKey(line: Pick<PosCartLine, "productId" | "variantId">): string {
  return `${line.productId}:${line.variantId ?? ""}`;
}

export function cartTotalCents(lines: PosCartLine[]): number {
  return lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
}

/** Troco em dinheiro; null enquanto o valor recebido não cobre o total. */
export function changeCents(totalCents: number, receivedCents: number | null): number | null {
  if (receivedCents === null || receivedCents < totalCents) return null;
  return receivedCents - totalCents;
}

/**
 * Adiciona um item à venda (somando à linha existente da mesma variante)
 * sem passar do saldo conhecido. Devolve a lista nova e, se a quantidade
 * foi limitada, um aviso para o operador.
 */
export function addToCart(lines: PosCartLine[], item: Omit<PosCartLine, "quantity">, quantity: number): { lines: PosCartLine[]; warning?: string } {
  const key = lineKey(item);
  const existing = lines.find((line) => lineKey(line) === key);
  const current = existing?.quantity ?? 0;
  const limit = Math.min(POS_MAX_QUANTITY, item.stockQuantity ?? POS_MAX_QUANTITY);
  const next = Math.min(current + quantity, limit);
  if (next <= current) {
    return { lines, warning: item.stockQuantity === 0 ? "Item sem saldo em estoque." : "Quantidade acima do saldo disponível." };
  }
  const warning = next < current + quantity ? "Quantidade limitada ao saldo disponível." : undefined;
  if (existing) {
    return { lines: lines.map((line) => (lineKey(line) === key ? { ...line, ...item, quantity: next } : line)), warning };
  }
  if (lines.length >= POS_MAX_ITEMS) return { lines, warning: `Uma venda aceita até ${POS_MAX_ITEMS} itens diferentes.` };
  return { lines: [...lines, { ...item, quantity: next }], warning };
}

// ---------------------------------------------------------------------
// Validação das Server Actions
// ---------------------------------------------------------------------

export const openCashSessionSchema = z.object({
  openingAmountCents: z.number().int().min(0).max(MAX_AMOUNT_CENTS),
  // JON-194: caixa escolhido; sem ele, abre o Caixa 1 da filial principal.
  registerId: z.uuid().nullable().optional(),
});

export const searchCatalogSchema = z.object({
  query: z.string().trim().min(2).max(100),
});

export const finalizeSaleSchema = z
  .object({
    cashSessionId: z.uuid(),
    idempotencyKey: z.uuid(),
    items: z
      .array(
        z.object({
          productId: z.uuid(),
          variantId: z.uuid().nullable(),
          quantity: z.number().int().min(1).max(POS_MAX_QUANTITY),
        }),
      )
      .min(1)
      .max(POS_MAX_ITEMS),
    paymentMethod: z.enum(POS_PAYMENT_METHODS),
    receivedAmountCents: z.number().int().min(0).max(MAX_AMOUNT_CENTS).nullable(),
    expectedTotalCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS),
    // JON-194: cliente, vendedor e retirada em outra filial (opcionais).
    customerId: z.uuid().nullable().optional(),
    salespersonId: z.uuid().nullable().optional(),
    pickupBranchId: z.uuid().nullable().optional(),
    // JON-196: números de série das unidades vendidas (produtos rastreados).
    serials: z
      .array(
        z.object({
          productId: z.uuid(),
          variantId: z.uuid().nullable(),
          serials: z.array(z.string().trim().min(3).max(80)).min(1).max(POS_MAX_QUANTITY),
        }),
      )
      .max(POS_MAX_ITEMS)
      .optional(),
  })
  .refine((data) => data.paymentMethod !== "cash" || (data.receivedAmountCents !== null && data.receivedAmountCents >= data.expectedTotalCents), {
    message: "O valor recebido é menor que o total.",
    path: ["receivedAmountCents"],
  });

export type FinalizeSaleInput = z.infer<typeof finalizeSaleSchema>;

export const closeCashSessionSchema = z.object({
  cashSessionId: z.uuid(),
  countedCashCents: z.number().int().min(0).max(MAX_AMOUNT_CENTS),
  note: z.string().trim().max(500).optional(),
});

// ---------------------------------------------------------------------
// Resultados
// ---------------------------------------------------------------------

export interface PosCatalogItem {
  productId: string;
  variantId: string | null;
  productName: string;
  variantLabel: string | null;
  sku: string | null;
  barcode: string | null;
  unitPriceCents: number;
  stockQuantity: number | null;
  exactMatch: boolean;
  trackSerial?: boolean;
}

export interface PosSaleResult {
  saleId: string;
  saleNumber: string;
  totalCents: number;
  paymentMethod: PosPaymentMethod;
  receivedCents: number;
  changeCents: number;
  replayed: boolean;
  /** Código que o cliente apresenta na filial de retirada (JON-194). */
  pickupCode?: string | null;
  pickupStatus?: string | null;
}

export interface PosSessionSummary {
  id: string;
  status: "open" | "closed";
  openedAt: string;
  openedByName: string | null;
  closedAt: string | null;
  closedByName: string | null;
  openingCents: number;
  cashSalesCents: number;
  expectedCashCents: number;
  pixCents: number;
  cardCents: number;
  salesCents: number;
  saleCount: number;
  countedCashCents: number | null;
  differenceCents: number | null;
  closingNote: string | null;
}

export type PosActionResult<T> = { status: "success"; data: T } | { status: "error"; message: string };

interface RawSummary {
  id: string;
  status: "open" | "closed";
  openedAt: string;
  openedByName: string | null;
  closedAt: string | null;
  closedByName: string | null;
  openingAmount: number | string;
  cashSalesTotal: number | string;
  expectedCash: number | string;
  pixTotal: number | string;
  cardTotal: number | string;
  salesTotal: number | string;
  saleCount: number;
  countedCash: number | string | null;
  cashDifference: number | string | null;
  closingNote: string | null;
}

export function mapSessionSummary(raw: RawSummary): PosSessionSummary {
  return {
    id: raw.id,
    status: raw.status,
    openedAt: raw.openedAt,
    openedByName: raw.openedByName,
    closedAt: raw.closedAt,
    closedByName: raw.closedByName,
    openingCents: toCents(raw.openingAmount),
    cashSalesCents: toCents(raw.cashSalesTotal),
    expectedCashCents: toCents(raw.expectedCash),
    pixCents: toCents(raw.pixTotal),
    cardCents: toCents(raw.cardTotal),
    salesCents: toCents(raw.salesTotal),
    saleCount: Number(raw.saleCount),
    countedCashCents: raw.countedCash === null ? null : toCents(raw.countedCash),
    differenceCents: raw.cashDifference === null ? null : toCents(raw.cashDifference),
    closingNote: raw.closingNote,
  };
}

/**
 * Traduz o erro do banco para o operador. As mensagens das funções
 * pos_* são estáveis (em inglês, como o resto do projeto) e nunca
 * carregam dado sensível; o nome do produto sem estoque é repassado.
 */
export function describePosError(message: string | undefined): string {
  const text = message ?? "";
  const stock = /insufficient stock for product (.+)$/.exec(text);
  if (stock) return `Estoque insuficiente para ${stock[1]}. Ajuste a quantidade.`;
  if (text.includes("cash session is closed")) return "O caixa está fechado. Abra um novo caixa para vender.";
  if (text.includes("this register is already open")) return "Este caixa já está aberto.";
  if (text.includes("already open")) return "Já existe um caixa aberto nesta loja.";
  if (text.includes("no access to this branch")) return "Você não atua na filial deste caixa.";
  if (text.includes("register not found")) return "Caixa não encontrado nesta loja.";
  if (text.includes("customer not found")) return "Cliente não encontrado nesta loja.";
  if (text.includes("salesperson is not a member")) return "O vendedor escolhido não vende nesta loja.";
  if (text.includes("pickup branch not found")) return "Filial de retirada não encontrada.";
  if (text.includes("serial numbers required")) return "Informe o número de série de cada unidade rastreada.";
  const serialMissing = /serial number not found: (.+)$/.exec(text);
  if (serialMissing) return `Número de série ${serialMissing[1]} não cadastrado para este produto.`;
  const serialTaken = /serial number not available: (.+)$/.exec(text);
  if (serialTaken) return `O número de série ${serialTaken[1]} já foi vendido ou não está em estoque.`;
  const serialVariant = /serial number belongs to another variation: (.+)$/.exec(text);
  if (serialVariant) return `O número de série ${serialVariant[1]} é de outra variação do produto.`;
  if (text.includes("cash session not found")) return "Caixa não encontrado nesta loja.";
  if (text.includes("sale total changed")) return "O preço de algum item mudou. Revise a venda antes de cobrar.";
  if (text.includes("received amount is less")) return "O valor recebido é menor que o total.";
  if (text.includes("already used for a different sale")) return "Esta tentativa de venda já foi usada com outro conteúdo. Recomece a venda.";
  if (text.includes("requires selecting a variant")) return "Escolha a variação do produto.";
  if (text.includes("no longer available") || text.includes("product is not available")) return "Um dos produtos não está mais disponível para venda.";
  if (text.includes("insufficient permission")) return "Você não tem permissão para operar o PDV.";
  if (text.includes("store is not available")) return "A loja não está disponível.";
  return "Não foi possível concluir a operação. Tente novamente.";
}
