import { ORDER_STATUS_LABELS, type OrderStatus } from "@/features/orders/schema";

const STATUS_STYLES: Record<OrderStatus, string> = {
  PENDING: "bg-surface-container-highest text-on-surface-variant",
  PAID: "bg-tone-success-container text-tone-success",
  PREPARING: "bg-tone-warning-container text-tone-warning",
  SHIPPED: "bg-tone-info-container text-tone-info",
  DELIVERED: "bg-tone-success-container text-tone-success",
  CANCELLED: "bg-tone-danger-container text-tone-danger",
};

/** Mesmo padrão visual de "Ativo"/"Inativo" (category-row.tsx) — badge de status, uma cor por estado da máquina de estados (migration 20260817220051). */
export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-1 font-label text-label-sm uppercase ${STATUS_STYLES[status]}`} data-badge="status">
      {ORDER_STATUS_LABELS[status]}
    </span>
  );
}
