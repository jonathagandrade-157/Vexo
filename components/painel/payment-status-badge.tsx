import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { PAYMENT_STATUS_LABELS, type PaymentStatus } from "@/features/orders/schema";

const PAYMENT_STATUS_TONES: Record<PaymentStatus, StatusTone> = {
  PENDING: "neutral",
  APPROVED: "success",
  REJECTED: "critical",
  CANCELLED: "critical",
  REFUNDED: "warning",
  EXTERNAL: "neutral",
};

/** Fase D2-B.3 — mesmo padrão visual de OrderStatusBadge, mas para payment_status (dimensão separada, nunca misturada com orders.status). */
export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
  return (
    <StatusBadge badge="payment" tone={PAYMENT_STATUS_TONES[status]}>
      {PAYMENT_STATUS_LABELS[status]}
    </StatusBadge>
  );
}
