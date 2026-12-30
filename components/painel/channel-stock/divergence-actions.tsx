"use client";

import { useRouter } from "next/navigation";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import { CHANNEL_LABELS } from "@/features/sales-channels/schema";
import { resolveStockDivergenceAction } from "@/features/sales-channels/stock-actions";
import type { StockDivergenceView } from "@/features/sales-channels/stock-data";
import type { SalesChannel } from "@/lib/sales-channels/types";

/**
 * As duas decisões de uma divergência de saldo (JON-179), usadas na conferência
 * de cada canal e na fila do início do painel. O número do canal nunca muda o
 * saldo sozinho: cada botão abre uma confirmação e a ação confere no servidor
 * se os números ainda são os que a pessoa viu (40001).
 */
export function DivergenceActions({
  channel,
  connectionId,
  item,
  tone = "outline",
}: {
  channel: SalesChannel;
  connectionId: string;
  item: StockDivergenceView;
  /** `ink`: botão principal em tinta neutra; `quiet`: os dois contornados, com 44 px de toque. Ambos para o bloco "O que fazer agora". */
  tone?: "outline" | "ink" | "quiet";
}) {
  const router = useRouter();
  const label = CHANNEL_LABELS[channel];
  const base = "rounded-lg px-3 py-1.5 font-label text-label-sm";
  const quiet = `${base} inline-flex min-h-11 items-center border border-outline-variant text-on-surface`;
  const buttonClass = tone === "quiet" ? quiet : tone === "ink" ? `${base} inline-flex min-h-11 items-center bg-inverse-surface font-semibold text-inverse-on-surface` : `${base} border border-outline-variant/50 text-on-surface hover:border-primary/50`;
  const secondaryClass = tone === "quiet" ? quiet : tone === "ink" ? `${base} inline-flex min-h-11 items-center border border-outline text-on-surface` : buttonClass;
  const resolve = (decision: "use_vexo" | "use_channel") => async () => {
    const r = await resolveStockDivergenceAction({
      connectionId,
      externalItemId: item.externalItemId,
      externalVariationId: item.externalVariationId,
      decision,
      seenVexoQuantity: item.vexoQuantity,
      seenChannelQuantity: item.channelQuantity,
    });
    return r.ok ? { status: "success" } : { status: "error", message: r.error };
  };
  return (
    <div className="flex flex-wrap gap-2" data-testid="stock-divergence-actions">
      <ConfirmDialog
        confirmLabel="Reenviar"
        description={`O ${label} recebe o saldo da Only Seller (${item.vexoQuantity}) assim que o envio de estoque estiver ligado.`}
        onConfirm={resolve("use_vexo")}
        onConfirmed={() => router.refresh()}
        title="Reenviar saldo da Only Seller"
        trigger={<span className={buttonClass}>Reenviar saldo da Only Seller</span>}
      />
      {item.channelQuantity !== null ? (
        <ConfirmDialog
          confirmLabel="Usar número do canal"
          description={`O saldo da Only Seller passa de ${item.vexoQuantity} para ${Math.max(item.channelQuantity, 0)} e é enviado a todos os canais ligados. Use só se o número do ${label} estiver certo (ex.: contagem feita lá). Fica registrado.`}
          onConfirm={resolve("use_channel")}
          onConfirmed={() => router.refresh()}
          title={`Usar o número do ${label}`}
          trigger={<span className={secondaryClass}>Usar {item.channelQuantity}</span>}
        />
      ) : null}
    </div>
  );
}
