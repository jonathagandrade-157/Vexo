import type { OrderTimeline as Timeline, TimelineStep } from "@/features/orders/order-timeline";
import { formatBrasilia } from "@/lib/date/brasilia";

import { TrackingCodeCopy } from "./tracking-code-copy";

const ICON: Record<TimelineStep["key"], string> = {
  received: "receipt_long",
  paid: "payments",
  preparing: "inventory_2",
  shipped: "local_shipping",
  ready: "storefront",
  delivered: "home",
  picked_up: "how_to_reg",
  cancelled: "cancel",
  refunded: "replay",
};

/**
 * Linha do tempo do pedido (comprador). Lista ordenada e legível por leitor
 * de tela: cada etapa diz se já aconteceu e quando, no horário de Brasília.
 * Volumes (mais de um, ou com rastreio) aparecem embaixo, com o código para
 * copiar. Sem animação: o estado vem do servidor a cada visita.
 */
export function OrderTimeline({ timeline }: { timeline: Timeline }) {
  return (
    <section aria-labelledby="order-timeline-title" className="rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6" data-testid="order-timeline">
      <h2 className="mb-4 flex items-center gap-2 font-headline text-headline-sm text-on-surface" id="order-timeline-title">
        <span aria-hidden className="material-symbols-outlined text-[var(--store-primary-text)]">
          timeline
        </span>
        Acompanhe seu pedido
      </h2>
      <ol className="flex flex-col">
        {timeline.steps.map((step, index) => {
          const last = index === timeline.steps.length - 1;
          const done = step.state === "done";
          const stopped = step.state === "stopped";
          return (
            <li className="relative flex gap-3 pb-5 last:pb-0" data-latest={step.latest || undefined} data-state={step.state} data-step={step.key} data-testid="order-timeline-step" key={step.key}>
              {last ? null : (
                <span
                  aria-hidden
                  className={`absolute left-[15px] top-8 h-[calc(100%-2rem)] w-0.5 ${done && timeline.steps[index + 1]?.state !== "upcoming" ? "bg-[var(--store-primary)]" : "bg-outline-variant/40"}`}
                />
              )}
              <span
                aria-hidden
                className={`relative z-10 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full ${
                  stopped
                    ? "bg-error-container text-on-error-container"
                    : done
                      ? "bg-[var(--store-primary)] text-[var(--store-on-primary)]"
                      : "border border-outline-variant/60 bg-surface text-on-surface-variant"
                }`}
              >
                <span className="material-symbols-outlined text-[18px]">{ICON[step.key]}</span>
              </span>
              <div className="flex min-w-0 flex-col pt-1">
                <p className={`font-label text-label-lg ${step.state === "upcoming" ? "text-on-surface-variant" : stopped ? "text-error" : "text-on-surface"}`}>
                  {step.label}
                  <span className="sr-only">{step.state === "upcoming" ? " (ainda não)" : step.latest ? " (etapa atual)" : " (concluída)"}</span>
                </p>
                {step.at ? (
                  <p className="font-body text-body-sm text-on-surface-variant">
                    <time dateTime={step.at}>{formatBrasilia(step.at)}</time>
                  </p>
                ) : null}
                {step.detail ? <p className="font-body text-body-sm text-on-surface-variant">{step.detail}</p> : null}
              </div>
            </li>
          );
        })}
      </ol>

      {timeline.packages.length > 0 ? (
        <ul className="mt-5 flex flex-col gap-3 border-t border-outline-variant/20 pt-4" data-testid="order-timeline-packages">
          {timeline.packages.map((pkg) => (
            <li className="flex flex-col gap-2 rounded-lg border border-outline-variant/30 bg-surface p-3" data-testid="order-timeline-package" key={pkg.number}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="font-label text-label-md text-on-surface">
                  {pkg.total > 1 ? `Volume ${pkg.number} de ${pkg.total}` : pkg.method === "pickup" ? "Retirada" : "Entrega"}
                  <span className="font-body text-body-sm text-on-surface-variant"> · {pkg.label}</span>
                </p>
                {pkg.at ? (
                  <p className="font-body text-body-sm text-on-surface-variant">
                    <time dateTime={pkg.at}>{formatBrasilia(pkg.at)}</time>
                  </p>
                ) : null}
              </div>
              {pkg.pickupCode ? (
                <p className="font-body text-body-sm text-on-surface" data-testid="pickup-code">
                  Código de retirada:{" "}
                  <strong className="font-mono text-body-lg tracking-widest">{pkg.pickupCode}</strong>
                  <span className="block text-on-surface-variant">Mostre este código na loja para retirar.</span>
                </p>
              ) : null}
              {pkg.trackingCode ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <p className="min-w-0 font-body text-body-sm text-on-surface">
                    {pkg.carrier ? `${pkg.carrier} · ` : ""}
                    Rastreio{" "}
                    <code className="select-all break-all rounded bg-surface-container px-1.5 py-0.5 font-mono text-body-sm" data-testid="tracking-code">
                      {pkg.trackingCode}
                    </code>
                  </p>
                  <TrackingCodeCopy code={pkg.trackingCode} />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
