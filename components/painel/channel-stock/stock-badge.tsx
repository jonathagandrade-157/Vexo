import { CHANNEL_STOCK_STATUS_LABELS, type ChannelStockStatus } from "@/features/sales-channels/stock-schema";

const STYLES: Record<ChannelStockStatus, string> = {
  none: "border border-outline-variant/50 text-on-surface-variant",
  pending: "bg-warning-bg text-warning",
  applied: "bg-success-bg text-success",
  review: "bg-error-container/20 text-error",
  reversed: "bg-blue-500/10 text-blue-500",
  error: "bg-error-container/20 text-error",
};

/** Situação do estoque local de um pedido de canal. */
export function StockBadge({ status }: { status: ChannelStockStatus }) {
  return (
    <span className={`inline-flex w-fit items-center rounded-full px-2 py-1 font-label text-label-sm  ${STYLES[status]}`} data-stock-status={status}>
      {CHANNEL_STOCK_STATUS_LABELS[status]}
    </span>
  );
}
