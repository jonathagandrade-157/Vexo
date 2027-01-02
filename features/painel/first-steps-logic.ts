import { startSellingStep } from "./start-selling";

/**
 * JON-247 — primeiros passos até a primeira venda, calculados de dado real
 * da loja (nunca do que o lojista respondeu no onboarding). Cada passo
 * cumprido some da fila. Leitura que falhou conta como não cumprido: a tela
 * nunca afirma um progresso que não conseguiu conferir.
 */
export const FIRST_STEP_KEYS = ["product", "stock", "publish", "sale"] as const;
export type FirstStepKey = (typeof FIRST_STEP_KEYS)[number];

export interface FirstStep {
  key: FirstStepKey;
  title: string;
  detail: string;
  done: boolean;
}

export interface FirstStepsInput {
  /** `false` = a loja nunca recebeu pedido; `null` = não deu para saber. */
  hasOrders: boolean | null;
  /** Venda no balcão ou em qualquer canal (resumo de vendas). */
  hasSales: boolean;
  tenantStatus: string;
  onboardingCompleted: boolean;
  storefrontBlocked: boolean | null;
  anyProduct: boolean;
  activeProducts: number | null;
  /** Produtos ativos sem estoque (`count_active_products_without_stock`). */
  activeWithoutStock: number | null;
  /** Vendas de todos os canais, de sempre (pedidos do site + balcão); `null` = não deu para contar. */
  salesTotal: number | null;
}

export type FirstStepsView =
  | { kind: "hidden" }
  | { kind: "queue"; steps: FirstStep[]; pending: FirstStep[]; doneCount: number; total: number }
  /** Os quatro passos cumpridos e só uma venda feita: a lista vira o primeiro recibo. */
  | { kind: "receipt"; steps: FirstStep[] };

export function firstSteps(input: FirstStepsInput): FirstStep[] {
  const published = startSellingStep({ ...input, hasOrders: false }) === "share";
  const withStock = input.activeProducts !== null && input.activeWithoutStock !== null ? input.activeProducts - input.activeWithoutStock : 0;
  const sold = input.hasOrders === true || input.hasSales;
  return [
    { key: "product", title: "Cadastrar o primeiro produto", detail: "Nome, preço e foto. Leva cerca de 2 minutos.", done: input.anyProduct || sold },
    { key: "stock", title: "Dizer quantas unidades você tem", detail: "Sem saldo o produto aparece como esgotado para o cliente.", done: withStock > 0 || sold },
    { key: "publish", title: "Colocar a loja no ar", detail: "Deixe pelo menos um produto ativo para o link da loja abrir.", done: published || sold },
    { key: "sale", title: "Fazer a primeira venda", detail: "No balcão ou pelo link da loja: o recibo aparece aqui.", done: sold },
  ];
}

/** Loja que já vendeu mais de uma vez, ou cuja venda não deu para conferir, não vê a fila (vê o que já existia). */
export function firstStepsView(input: FirstStepsInput): FirstStepsView {
  if (input.hasOrders === null || input.tenantStatus === "suspended" || input.tenantStatus === "deleted") return { kind: "hidden" };
  const steps = firstSteps(input);
  const pending = steps.filter((s) => !s.done);
  if (pending.length === 0) return input.salesTotal === 1 ? { kind: "receipt", steps } : { kind: "hidden" };
  return { kind: "queue", steps, pending, doneCount: steps.length - pending.length, total: steps.length };
}
