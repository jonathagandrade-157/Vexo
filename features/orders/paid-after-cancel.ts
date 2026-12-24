/**
 * JON-222 rev4 — pagamento recebido em pedido cancelado.
 *
 * Um pedido cancelado pode ficar com o pagamento aprovado por dois
 * caminhos: a aprovação chega depois do cancelamento (o cliente pagou
 * tarde) ou o lojista cancela um pedido já pago (`update_order_status`
 * nunca mexe em `payment_status`). Nos dois o dinheiro está com a loja e
 * o pedido não vai ser entregue, então os dois precisam de aviso.
 *
 * A decisão atual continua: o pedido não reabre, o estoque não baixa e o
 * título financeiro não é liquidado. Nada aqui grava; só lê.
 *
 * Regra única (lista, filtro e card do painel usam a mesma):
 * `orders.status = 'CANCELLED'` e `orders.payment_status = 'APPROVED'`.
 * Um reembolso posterior troca `payment_status` para `REFUNDED`, que é
 * final, e o aviso some.
 */

/** Valor do parâmetro `alerta` da lista de pedidos. */
export const PAID_AFTER_CANCEL_ALERT = "pago-apos-cancelamento";

export const PAID_AFTER_CANCEL_HREF = `/painel/pedidos?alerta=${PAID_AFTER_CANCEL_ALERT}`;

export const PAID_AFTER_CANCEL_ORDER_STATUS = "CANCELLED";
export const PAID_AFTER_CANCEL_PAYMENT_STATUS = "APPROVED";

/** Rótulo curto da marcação na lista (texto, não só cor). */
export const PAID_AFTER_CANCEL_BADGE = "Pago após cancelar";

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

export function paidAfterCancelCopy(timing: PaidAfterCancelTiming, viaGateway: boolean): PaidAfterCancelCopy {
  return {
    title: TITLES[timing],
    facts:
      "O pagamento está aprovado, mas o pedido continua cancelado: ele não foi reaberto, o estoque não foi baixado e o valor não entrou no financeiro.",
    action: viaGateway
      ? "Confira o pagamento no provedor e devolva o valor ao cliente, ou combine com ele como seguir (por exemplo, um novo pedido)."
      : "Confira o pagamento recebido e devolva o valor ao cliente, ou combine com ele como seguir (por exemplo, um novo pedido).",
    clears: viaGateway
      ? "Este aviso some quando o provedor confirmar o reembolso."
      : "Pagamento confirmado pela loja: o VEXO ainda não registra a devolução, então este aviso continua aqui como lembrete.",
  };
}

export function paidAfterCancelSummary(count: number): string {
  return count === 1
    ? "1 pedido cancelado com pagamento recebido"
    : `${count} pedidos cancelados com pagamento recebido`;
}
