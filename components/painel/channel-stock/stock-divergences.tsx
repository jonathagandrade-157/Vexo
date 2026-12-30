"use client";

import { DivergenceActions } from "@/components/painel/channel-stock/divergence-actions";
import { CHANNEL_LABELS } from "@/features/sales-channels/schema";
import { describePublishError } from "@/features/sales-channels/stock-schema";
import type { StockDivergenceView } from "@/features/sales-channels/stock-data";
import type { SalesChannel } from "@/lib/sales-channels/types";
import { formatBrasilia } from "@/lib/date/brasilia";

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  return formatBrasilia(value, "dateTime");
}

const PUBLISH_LABEL: Record<string, string> = {
  pending: "na fila",
  sending: "enviando",
  confirmed: "confirmado",
  failed: "falhou, nova tentativa agendada",
  blocked: "recusado pelo canal",
};

/**
 * Conferência de saldo (JON-179). O número lido do canal nunca muda o saldo
 * da VEXO sozinho: o gestor decide cada divergência.
 */
export function StockDivergences({
  channel,
  connectionId,
  canManage,
  items,
}: {
  channel: SalesChannel;
  connectionId: string;
  canManage: boolean;
  items: StockDivergenceView[];
}) {
  const label = CHANNEL_LABELS[channel];
  if (items.length === 0) {
    return (
      <p className="font-body text-body-sm text-on-surface-variant" data-testid="stock-divergences-empty">
        Nenhuma divergência: os anúncios vinculados mostram o mesmo saldo da Only Seller.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid="stock-divergences">
      <p className="font-body text-body-sm text-on-surface-variant">
        {items.length} anúncio(s) com número diferente da Only Seller ou envio pendente. O número do {label} nunca altera o saldo da Only Seller sozinho.
      </p>
      <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest">
        {items.map((item) => {
          const key = `${item.externalItemId}#${item.externalVariationId}`;
          return (
            <li className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between" data-testid="stock-divergence" key={key}>
              <div className="min-w-0">
                <p className="truncate font-label text-label-md text-on-surface">
                  {item.productName}
                  {item.variationLabel ? <span className="text-on-surface-variant"> · {item.variationLabel}</span> : null}
                </p>
                <p className="font-body text-body-sm text-on-surface-variant">
                  Only Seller <strong className="text-on-surface">{item.vexoQuantity}</strong> · {label}{" "}
                  <strong className="text-on-surface">{item.channelQuantity ?? "—"}</strong> (lido {formatDateTime(item.channelReadAt)})
                  {item.publishStatus ? ` · envio ${PUBLISH_LABEL[item.publishStatus] ?? item.publishStatus}` : ""}
                  {item.confirmedAt ? ` · último confirmado ${item.confirmedQuantity} em ${formatDateTime(item.confirmedAt)}` : ""}
                </p>
                {item.publishStatus === "failed" || item.publishStatus === "blocked" ? (
                  <p className="font-body text-body-sm text-amber-300" data-testid="stock-divergence-reason">
                    {describePublishError(item.lastErrorCode)}
                  </p>
                ) : null}
              </div>
              {canManage ? <DivergenceActions channel={channel} connectionId={connectionId} item={item} /> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
