import { PAYMENT_STATUS_LABELS, type PaymentStatus } from "@/features/orders/schema";

const PAYMENT_STATUS_STYLES: Record<PaymentStatus, string> = {
  PENDING: "bg-surface-container-highest text-on-surface-variant",
  APPROVED: "bg-tone-success-container text-tone-success",
  REJECTED: "bg-tone-danger-container text-tone-danger",
  CANCELLED: "bg-tone-danger-container text-tone-danger",
  REFUNDED: "bg-tone-warning-container text-tone-warning",
  EXTERNAL: "bg-tone-violet-container text-tone-violet",
};

/** Fase D2-B.3 — mesmo padrão visual de OrderStatusBadge, mas para payment_status (dimensão separada, nunca misturada com orders.status). */
export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-1 font-label text-label-sm uppercase ${PAYMENT_STATUS_STYLES[status]}`} data-badge="payment">
      {PAYMENT_STATUS_LABELS[status]}
    </span>
  );
}
