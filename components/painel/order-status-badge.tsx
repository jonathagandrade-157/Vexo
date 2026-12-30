import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { ORDER_STATUS_LABELS, type OrderStatus } from "@/features/orders/schema";

const STATUS_TONES: Record<OrderStatus, StatusTone> = {
  PENDING: "neutral",
  PAID: "brand",
  PREPARING: "warning",
  SHIPPED: "neutral",
  DELIVERED: "success",
  CANCELLED: "critical",
};

/** Badge de status do pedido — uma cor por estado da máquina de estados (migration 20260817220051); o texto sempre diz o estado. */
export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return (
    <StatusBadge badge="status" tone={STATUS_TONES[status]}>
      {ORDER_STATUS_LABELS[status]}
    </StatusBadge>
  );
}
