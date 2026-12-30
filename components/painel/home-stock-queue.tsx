import Link from "next/link";

import { DivergenceActions } from "@/components/painel/channel-stock/divergence-actions";
import { describeStockLine, countByChannel, filterStockQueue, STOCK_QUEUE_CHANNELS, STOCK_QUEUE_LIMIT, urgencyTier, type StockQueue } from "@/features/painel/stock-queue-logic";
import { CHANNEL_LABELS } from "@/features/sales-channels/schema";
import { describePublishError } from "@/features/sales-channels/stock-schema";
import { formatBrasilia } from "@/lib/date/brasilia";
import type { SalesChannel } from "@/lib/sales-channels/types";

import { StockQueueRetry } from "./home-stock-queue-retry";

const TAG: Record<0 | 1 | 2 | 3, { label: string; className: string }> = {
  0: { label: "Pode faltar", className: "bg-tone-danger-container text-tone-danger" },
  1: { label: "Envio parado", className: "bg-tone-warning-container text-tone-warning" },
  2: { label: "Vende menos", className: "bg-tone-info-container text-tone-info" },
  3: { label: "Sem leitura", className: "bg-surface-container-high text-on-surface-variant" },
};

const hrefFor = (channel: SalesChannel | null) => (channel ? `/painel?canal=${channel}` : "/painel");

/**
 * "O que fazer agora", parte do saldo (JON-247): as divergências de todos os
 * canais numa fila só, em ordem de urgência, com a ação na própria linha. O
 * filtro por canal vai na URL (`?canal=`), então "voltar" do detalhe cai na
 * mesma lista. Quem só vê (sem `sales_channels.manage`) lê a linha, sem botão.
 */
export function HomeStockQueue({ queue, channel }: { queue: Extract<StockQueue, { status: "ok" }>; channel: SalesChannel | null }) {
  const counts = countByChannel(queue.lines);
  const visible = filterStockQueue(queue.lines, channel);
  const shown = visible.slice(0, STOCK_QUEUE_LIMIT);
  const connected = STOCK_QUEUE_CHANNELS.filter((c) => counts[c] > 0);
  return (
    <div className="flex flex-col gap-3" data-testid="home-stock-queue">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="font-headline text-title-lg font-semibold text-on-surface">
          Saldo diferente entre canais <span className="font-label text-label-md text-on-surface-variant">({queue.lines.length})</span>
        </h3>
        <p className="font-body text-body-sm text-on-surface-variant">O número do canal nunca muda o seu saldo sozinho. Você decide.</p>
      </div>

      {connected.length > 1 ? (
        <nav aria-label="Filtrar por canal" className="flex flex-wrap gap-2" data-testid="home-stock-filter">
          {[null, ...connected].map((c) => {
            const active = c === channel;
            return (
              <Link
                aria-current={active ? "true" : undefined}
                className={`inline-flex min-h-11 items-center rounded-full border px-4 font-label text-label-md ${active ? "border-on-surface bg-inverse-surface text-inverse-on-surface" : "border-outline-variant text-on-surface"}`}
                data-testid={`home-stock-filter-${c ?? "todos"}`}
                href={hrefFor(c)}
                key={c ?? "todos"}
                replace
                scroll={false}
              >
                {c ? CHANNEL_LABELS[c] : "Todos"} ({c ? counts[c] : queue.lines.length})
              </Link>
            );
          })}
        </nav>
      ) : null}

      {shown.length === 0 ? (
        <p className="font-body text-body-md text-on-surface-variant" data-testid="home-stock-filter-empty">
          Nenhuma divergência neste canal.
        </p>
      ) : (
        <ul className="flex flex-col border-y border-dashed border-outline">
          {shown.map(({ key, channel: lineChannel, connectionId, item }) => {
            const tier = urgencyTier(item);
            const failure = item.publishStatus === "failed" || item.publishStatus === "blocked" ? describePublishError(item.lastErrorCode) : null;
            return (
              <li className="flex flex-col gap-3 border-b border-surface-container-highest py-4 last:border-b-0" data-channel={lineChannel} data-testid="home-stock-line" data-tier={tier} key={key}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className={`rounded px-2 py-0.5 font-label text-label-sm font-semibold uppercase tracking-wide ${TAG[tier].className}`}>{TAG[tier].label}</span>
                  <span className="font-label text-label-md text-on-surface-variant">{CHANNEL_LABELS[lineChannel]}</span>
                </div>
                <div className="min-w-0">
                  <Link className="font-headline text-title-md font-semibold text-on-surface underline-offset-4 hover:underline" data-testid="home-stock-detail" href={`/painel/canais#estoque-${lineChannel}`}>
                    {item.productName}
                    {item.variationLabel ? <span className="font-body font-normal text-on-surface-variant"> · {item.variationLabel}</span> : null}
                  </Link>
                  <p className="mt-1 font-body text-body-md text-on-surface">{describeStockLine(lineChannel, item)}</p>
                  <dl className="mt-2 grid grid-cols-[auto_auto_1fr] items-baseline gap-x-4 gap-y-1 font-body text-body-sm text-on-surface-variant">
                    <div>
                      <dt>Only Seller</dt>
                      <dd className="font-headline text-title-lg font-semibold text-on-surface tabular-nums" data-testid="home-stock-vexo">
                        {Math.max(item.vexoQuantity, 0)}
                      </dd>
                    </div>
                    <div>
                      <dt>{CHANNEL_LABELS[lineChannel]}</dt>
                      <dd className="font-headline text-title-lg font-semibold text-on-surface tabular-nums" data-testid="home-stock-channel">
                        {item.channelQuantity ?? "—"}
                      </dd>
                    </div>
                    <div>
                      <dt>Última leitura</dt>
                      <dd className="text-on-surface">{item.channelReadAt ? formatBrasilia(item.channelReadAt, "dateTime") : "nunca lido"}</dd>
                    </div>
                  </dl>
                  {failure ? (
                    <p className="mt-2 font-body text-body-sm text-tone-warning" data-testid="home-stock-failure">
                      {failure}
                    </p>
                  ) : null}
                </div>
                {queue.canManage ? <DivergenceActions channel={lineChannel} connectionId={connectionId} item={item} tone={tier === 0 ? "ink" : "quiet"} /> : null}
              </li>
            );
          })}
        </ul>
      )}

      {visible.length > shown.length ? (
        <Link className="w-fit font-label text-label-md text-on-surface underline underline-offset-4" data-testid="home-stock-more" href="/painel/canais">
          Ver todas as {visible.length} em Canais de venda
        </Link>
      ) : null}
      {!queue.canManage ? (
        <p className="font-body text-body-sm text-on-surface-variant" data-testid="home-stock-readonly">
          Seu acesso permite só conferir. Quem gerencia os canais decide o saldo.
        </p>
      ) : null}
    </div>
  );
}

/** A leitura falhou: a tela diz o que fazer e deixa tentar de novo (nunca "nenhuma divergência"). */
export function HomeStockQueueError() {
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border border-tone-warning/50 bg-tone-warning-container/30 p-4" data-testid="home-stock-error" role="alert">
      <p className="font-body text-body-md text-on-surface">Não deu para conferir o saldo dos canais agora. Isso não quer dizer que está tudo certo.</p>
      <div className="flex flex-wrap gap-2">
        <StockQueueRetry />
        <Link className="inline-flex min-h-11 items-center rounded-lg border border-outline px-4 font-label text-label-md text-on-surface" href="/painel/canais">
          Conferir em Canais de venda
        </Link>
      </div>
    </div>
  );
}
