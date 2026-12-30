/**
 * JON-222 rev4/4b — pagamento aprovado em pedido cancelado.
 *
 * Um pedido cancelado pode ficar com o pagamento aprovado por dois
 * caminhos: a aprovação chega depois do cancelamento (o cliente pagou
 * tarde) ou o lojista cancela um pedido já pago (`update_order_status`
 * nunca mexe em `payment_status`). Nos dois o dinheiro está com a loja e
 * o pedido não vai ser entregue, então os dois precisam de aviso.
 *
 * O que o banco faz (e os textos dizem, nada além disso):
 * - o pedido não reabre: `apply_payment_update` só leva PENDING a PAID;
 * - `update_order_status` devolve ao estoque, no cancelamento, as unidades
 *   que o pedido tinha reservado (nos dois caminhos);
 * - o financeiro segue o título do pedido, não a ordem dos fatos:
 *   cancelar sem pagamento fecha o título (`cancelled_by_order`); a
 *   aprovação depois reabre e liquida esse título, e liquida o título aberto
 *   de quem pagou antes de cancelar. Só estorna em REFUNDED. O título fica
 *   sem liquidação apenas se já tinha sido cancelado por pagamento
 *   recusado/cancelado. Por isso a frase do financeiro vem do título real
 *   (`SiteOrderFinanceState`), não do momento.
 *
 * Regra única (lista, filtro e card do painel usam a mesma):
 * `orders.status = 'CANCELLED'` e `orders.payment_status = 'APPROVED'`.
 * Um reembolso posterior troca `payment_status` para `REFUNDED`, que é
 * final, e o aviso some. Os nomes `PAID_AFTER_CANCEL_*` são históricos: a
 * regra cobre os dois caminhos, e o texto na tela diz "Cancelado com
 * pagamento".
 */

/** Valor do parâmetro `alerta` da lista de pedidos. */
export const PAID_AFTER_CANCEL_ALERT = "cancelado-com-pagamento";

export const PAID_AFTER_CANCEL_HREF = `/painel/pedidos?alerta=${PAID_AFTER_CANCEL_ALERT}`;

export const PAID_AFTER_CANCEL_ORDER_STATUS = "CANCELLED";
export const PAID_AFTER_CANCEL_PAYMENT_STATUS = "APPROVED";

/** Rótulo curto da marcação na lista (texto, não só cor). Vale para os dois caminhos (pago antes ou depois de cancelar). */
export const PAID_AFTER_CANCEL_BADGE = "Cancelado com pagamento";

/** Rótulo do filtro da lista. */
export const PAID_AFTER_CANCEL_FILTER_LABEL = "Só cancelados com pagamento";

export function isPaidAfterCancel(order: { status: string; payment_status: string }): boolean {
  return order.status === PAID_AFTER_CANCEL_ORDER_STATUS && order.payment_status === PAID_AFTER_CANCEL_PAYMENT_STATUS;
}

export type PaidAfterCancelTiming = "after_cancel" | "before_cancel" | "unknown";

interface HistoryEntry {
  action: string;
  after: unknown;
  created_at: string;
}

/** Momento do cancelamento pelo histórico do pedido (`audit_logs`), ou `null` se não houver registro. */
export function cancelledAt(history: HistoryEntry[]): string | null {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i]!;
    const after = entry.after as { status?: unknown } | null;
    if (entry.action === "ORDER_STATUS_CHANGED" && after?.status === PAID_AFTER_CANCEL_ORDER_STATUS) return entry.created_at;
  }
  return null;
}

/**
 * Ordem entre aprovação e cancelamento. `paid_at` guarda a primeira
 * aprovação (migration 20261222380000). Sem um dos dois (por exemplo, sem
 * permissão para ver o pagamento) a ordem fica `unknown`.
 */
export function paidAfterCancelTiming(history: HistoryEntry[], paidAt: string | null | undefined): PaidAfterCancelTiming {
  const cancelled = cancelledAt(history);
  if (!cancelled || !paidAt) return "unknown";
  const paid = Date.parse(paidAt);
  const cancel = Date.parse(cancelled);
  if (Number.isNaN(paid) || Number.isNaN(cancel)) return "unknown";
  return paid > cancel ? "after_cancel" : "before_cancel";
}

const TITLES: Record<PaidAfterCancelTiming, string> = {
  after_cancel: "Pagamento recebido depois do cancelamento",
  before_cancel: "Pedido cancelado com pagamento recebido",
  unknown: "Pagamento recebido em pedido cancelado",
};

export interface PaidAfterCancelCopy {
  title: string;
  /** O que aconteceu. */
  facts: string;
  /** O que o lojista deve fazer. */
  action: string;
  /** Quando o aviso some. */
  clears: string;
}

/**
 * Estado do título a receber do pedido no financeiro: `received` = tem
 * liquidação (o valor está como recebido); `not_received` = sem liquidação;
 * `null` = não deu para ler (sem permissão `finance.view` ou erro), e o
 * texto não fala do financeiro.
 */
export type SiteOrderFinanceState = "received" | "not_received" | null;

const TIMING_FACTS: Record<PaidAfterCancelTiming, string> = {
  after_cancel: "O pagamento foi aprovado depois que o pedido foi cancelado. O pedido continua cancelado e não foi reaberto.",
  before_cancel: "O pedido já estava pago quando foi cancelado. Ele continua cancelado e não foi reaberto.",
  // Sem saber a ordem, só o que vale sempre.
  unknown: "O pagamento está aprovado e o pedido está cancelado.",
};

const STOCK_FACT = "As unidades que o pedido reservou voltaram ao estoque no cancelamento.";

const FINANCE_FACTS: Record<Exclude<SiteOrderFinanceState, null>, string> = {
  received: "No financeiro, o valor está registrado como recebido.",
  not_received: "No financeiro, o valor não está registrado como recebido.",
};

export function paidAfterCancelFacts(timing: PaidAfterCancelTiming, finance: SiteOrderFinanceState): string {
  if (timing === "unknown") return TIMING_FACTS.unknown;
  return [TIMING_FACTS[timing], STOCK_FACT, finance ? FINANCE_FACTS[finance] : null].filter(Boolean).join(" ");
}

export function paidAfterCancelCopy(timing: PaidAfterCancelTiming, viaGateway: boolean, finance: SiteOrderFinanceState = null): PaidAfterCancelCopy {
  return {
    title: TITLES[timing],
    facts: paidAfterCancelFacts(timing, finance),
    action: viaGateway
      ? "Confira o pagamento no provedor e devolva o valor ao cliente, ou combine com ele como seguir (por exemplo, um novo pedido)."
      : "Confira o pagamento recebido e devolva o valor ao cliente, ou combine com ele como seguir (por exemplo, um novo pedido).",
    clears: viaGateway
      ? finance === "received"
        ? "Quando o provedor confirmar o reembolso, a Only Seller registra o estorno no financeiro e este aviso some."
        : "Este aviso some quando o provedor confirmar o reembolso."
      : "Pagamento confirmado pela loja: a Only Seller ainda não registra a devolução, então este aviso continua aqui como lembrete.",
  };
}

export function paidAfterCancelSummary(count: number): string {
  return count === 1
    ? "1 pedido cancelado com pagamento recebido"
    : `${count} pedidos cancelados com pagamento recebido`;
}
