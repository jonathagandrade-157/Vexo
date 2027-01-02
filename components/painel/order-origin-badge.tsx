import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { ORDER_SOURCE_LABELS, type OrderSource } from "@/features/orders/schema";

const ORIGIN_TONES: Record<OrderSource, StatusTone> = {
  vexo_checkout: "neutral",
  whatsapp: "neutral",
};

/** Fase D2-B.3 — de onde o pedido veio (auditoria §5). Neutro: origem não é alerta nem sucesso, só informação. */
export function OrderOriginBadge({ source }: { source: OrderSource }) {
  return (
    <StatusBadge badge="origin" tone={ORIGIN_TONES[source]}>
      {ORDER_SOURCE_LABELS[source]}
    </StatusBadge>
  );
}
