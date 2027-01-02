import { normalizeBrazilianPhone } from "@/lib/whatsapp/phone";
import { buildWhatsappLink } from "@/lib/whatsapp/link";

/** Chave do plano (rascunho `supabase/migrations/20270102133000_abandoned_carts.sql`). Sem ela nada é registrado nem mostrado (fail-closed). */
export const ABANDONED_CART_FEATURE = "abandoned_cart_recovery";

/** Passou 1 hora sem pedido: conta como abandonado. */
export const ABANDON_AFTER_MS = 60 * 60 * 1000;
/** Dados pessoais do carrinho somem depois de 30 dias da última atividade (LGPD). */
export const RETENTION_DAYS = 30;
export const MAX_SNAPSHOT_ITEMS = 50;
export const MAX_ITEM_QUANTITY = 99;

/** Texto mostrado ao lado da caixa de aceite. O número da versão vai junto no registro, para provar o que a pessoa leu. */
export const CONSENT_VERSION = "2027-01";
export const CONSENT_TEXT = "Quero receber um lembrete do meu carrinho por e-mail ou WhatsApp. Posso pedir para apagar esses dados quando quiser.";

export interface SnapshotItem {
  productId: string;
  variantId: string | null;
  name: string;
  variantLabel: string | null;
  quantity: number;
}

export interface AbandonedCartRecord {
  id: string;
  createdAt: string;
  updatedAt: string;
  contactEmail: string | null;
  contactPhone: string | null;
  total: number;
  items: SnapshotItem[];
  step: string;
  remindedAt: string | null;
  orderId: string | null;
  orderedAt: string | null;
}

export type CartStatus = "in_progress" | "abandoned" | "recovered" | "converted";

/**
 * - `converted`: virou pedido sem que a loja tivesse lembrado (some da lista).
 * - `recovered`: virou pedido DEPOIS do lembrete (conta na taxa de recuperação).
 * - `abandoned`: sem pedido e parado há 1 hora ou mais.
 * - `in_progress`: sem pedido, ainda dentro da primeira hora (a pessoa pode estar comprando).
 */
export function cartStatus(record: Pick<AbandonedCartRecord, "updatedAt" | "orderId" | "orderedAt" | "remindedAt">, now: Date): CartStatus {
  if (record.orderId) {
    if (record.remindedAt && record.orderedAt && Date.parse(record.orderedAt) >= Date.parse(record.remindedAt)) return "recovered";
    return "converted";
  }
  return now.getTime() - Date.parse(record.updatedAt) >= ABANDON_AFTER_MS ? "abandoned" : "in_progress";
}

export const PERIOD_OPTIONS = [7, 30] as const;
export type PeriodDays = (typeof PERIOD_OPTIONS)[number];
export const DEFAULT_PERIOD: PeriodDays = 30;

export function parsePeriod(raw: string | string[] | undefined): PeriodDays {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === "7" ? 7 : DEFAULT_PERIOD;
}

export function periodStart(now: Date, days: PeriodDays): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export interface AbandonedSummary {
  abandonedCount: number;
  /** Soma dos carrinhos abandonados que ainda não viraram pedido. */
  valueAtRisk: number;
  remindedCount: number;
  recoveredCount: number;
  recoveredValue: number;
  /** Dos carrinhos lembrados, quantos viraram pedido. `null` enquanto ninguém foi lembrado (não inventa 0%). */
  recoveryRate: number | null;
}

/** Tudo vem dos registros do período (última atividade dentro da janela). Dinheiro em reais, arredondado em centavos. */
export function summarize(records: readonly AbandonedCartRecord[], now: Date, days: PeriodDays): AbandonedSummary {
  const start = periodStart(now, days).getTime();
  let abandonedCount = 0;
  let valueAtRisk = 0;
  let remindedCount = 0;
  let recoveredCount = 0;
  let recoveredValue = 0;
  for (const record of records) {
    if (Date.parse(record.updatedAt) < start) continue;
    const status = cartStatus(record, now);
    if (status === "abandoned") {
      abandonedCount += 1;
      valueAtRisk += record.total;
    }
    if (status === "recovered") {
      recoveredCount += 1;
      recoveredValue += record.total;
    }
    if (record.remindedAt && (status === "abandoned" || status === "recovered")) remindedCount += 1;
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    abandonedCount,
    valueAtRisk: round(valueAtRisk),
    remindedCount,
    recoveredCount,
    recoveredValue: round(recoveredValue),
    recoveryRate: remindedCount === 0 ? null : recoveredCount / remindedCount,
  };
}

/** Lista da tela: só os abandonados do período, mais recentes primeiro. */
export function listAbandoned(records: readonly AbandonedCartRecord[], now: Date, days: PeriodDays): AbandonedCartRecord[] {
  const start = periodStart(now, days).getTime();
  return records
    .filter((r) => Date.parse(r.updatedAt) >= start && cartStatus(r, now) === "abandoned")
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export interface NormalizedContact {
  email: string | null;
  phone: string | null;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * LGPD: sem aceite explícito não sai NADA daqui (`null`), e quem chama não grava. Com aceite, guarda só o que é
 * utilizável (e-mail bem formado e/ou telefone brasileiro válido); se nenhum dos dois serve, também `null`.
 */
export function normalizeContactWithConsent(input: { consent: boolean; email?: string | null; phone?: string | null }): NormalizedContact | null {
  if (input.consent !== true) return null;
  const rawEmail = (input.email ?? "").trim().toLowerCase();
  const email = rawEmail.length <= 254 && EMAIL_PATTERN.test(rawEmail) ? rawEmail : null;
  const phone = input.phone ? normalizeBrazilianPhone(input.phone) : null;
  if (!email && !phone) return null;
  return { email, phone };
}

/** Número para o wa.me: `normalizeBrazilianPhone` devolve com DDI 55; o que foi guardado já passou por ela. */
export function whatsappDestination(phone: string | null): string | null {
  return phone ? normalizeBrazilianPhone(phone) : null;
}

export function formatReais(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Mensagem inicial do lembrete (a loja edita antes de abrir o WhatsApp). Nunca cita preço: o link mostra o valor de hoje. */
export function buildReminderMessage(input: { storeName: string; resumeUrl: string; forgetUrl: string }): string {
  return [
    `Olá! Aqui é da ${input.storeName}. Você deixou alguns itens no carrinho e eles ainda estão à sua espera.`,
    `Para continuar de onde parou (o link vale por 7 dias): ${input.resumeUrl}`,
    `Não quer mais receber lembretes? É só abrir ${input.forgetUrl} e apagamos seus dados.`,
  ].join("\n\n");
}

export function buildReminderWhatsappLink(phone: string | null, message: string): string | null {
  const destination = whatsappDestination(phone);
  return destination ? buildWhatsappLink(destination, message) : null;
}

export function summarizeItems(items: readonly SnapshotItem[], maxNames = 2): string {
  if (items.length === 0) return "Sem itens";
  const names = items.slice(0, maxNames).map((i) => `${i.quantity}× ${i.name}${i.variantLabel ? ` (${i.variantLabel})` : ""}`);
  const rest = items.length - names.length;
  return rest > 0 ? `${names.join(", ")} e mais ${rest}` : names.join(", ");
}

// ─── Retomada: o carrinho é refeito com o preço e o estoque DE HOJE ────────────────────────────────

export interface LiveProductState {
  /** Produto (e variante, se houver) ainda ativos. */
  active: boolean;
  /** `null` = estoque não controlado (sempre disponível). */
  stock: number | null;
}

export interface ResumePlan {
  keep: { productId: string; variantId: string | null; quantity: number; name: string }[];
  dropped: { name: string; reason: "unavailable" | "out_of_stock" }[];
  reduced: { name: string; from: number; to: number }[];
}

export function liveKey(productId: string, variantId: string | null): string {
  return `${productId}|${variantId ?? ""}`;
}

/** O preço nunca entra aqui de propósito: `cart_items` não tem preço, o carrinho refeito lê o preço vigente. */
export function planResume(items: readonly SnapshotItem[], live: ReadonlyMap<string, LiveProductState>): ResumePlan {
  const plan: ResumePlan = { keep: [], dropped: [], reduced: [] };
  for (const item of items.slice(0, MAX_SNAPSHOT_ITEMS)) {
    const state = live.get(liveKey(item.productId, item.variantId));
    if (!state || !state.active) {
      plan.dropped.push({ name: item.name, reason: "unavailable" });
      continue;
    }
    const wanted = Math.min(Math.max(1, Math.floor(item.quantity)), MAX_ITEM_QUANTITY);
    if (state.stock !== null && state.stock <= 0) {
      plan.dropped.push({ name: item.name, reason: "out_of_stock" });
      continue;
    }
    const quantity = state.stock === null ? wanted : Math.min(wanted, state.stock);
    if (quantity < wanted) plan.reduced.push({ name: item.name, from: wanted, to: quantity });
    plan.keep.push({ productId: item.productId, variantId: item.variantId, quantity, name: item.name });
  }
  return plan;
}

export type ResumeNotice = "expired" | "invalid" | "ordered" | "partial" | "empty" | "ok";

/** Aviso mostrado no carrinho depois do link de retomada. */
export function resumeNoticeFor(plan: ResumePlan): ResumeNotice {
  if (plan.keep.length === 0) return "empty";
  return plan.dropped.length > 0 || plan.reduced.length > 0 ? "partial" : "ok";
}

export function resumeNoticeText(notice: string | undefined): { tone: "info" | "warning"; text: string } | null {
  switch (notice) {
    case "ok":
      return { tone: "info", text: "Pronto, seu carrinho voltou como você deixou. Os preços são os de hoje." };
    case "partial":
      return { tone: "warning", text: "Seu carrinho voltou, mas alguns itens mudaram: o que acabou ou saiu de venda não entrou, e as quantidades seguem o estoque de hoje. Os preços são os de hoje." };
    case "empty":
      return { tone: "warning", text: "Os itens do seu carrinho não estão mais disponíveis. Dê uma olhada na loja, tem novidades." };
    case "expired":
      return { tone: "warning", text: "Este link de retomada venceu (ele vale por 7 dias). Escolha seus produtos de novo, é rápido." };
    case "invalid":
      return { tone: "warning", text: "Não conseguimos abrir este link. Escolha seus produtos de novo, é rápido." };
    case "ordered":
      return { tone: "info", text: "Este carrinho já virou um pedido. Obrigado pela compra!" };
    default:
      return null;
  }
}
