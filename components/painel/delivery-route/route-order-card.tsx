"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { buttonClassName } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatPrice } from "@/features/products/format-price";
import {
  amountToCollect,
  routeAddressLines,
  routePhoneLabel,
  routeSlotLabel,
  routeStage,
  routeTelHref,
  routeWhatsappLink,
  type RouteOrder,
} from "@/features/shipping/delivery-route";
import { markDeliveredAction, markOutForDeliveryAction, type RouteActionResult } from "@/features/shipping/delivery-route-actions";

const STAGE_LABEL = { waiting: "Na loja", out: "Saiu para entrega", delivered: "Entregue" } as const;
const STAGE_TONE = { waiting: "neutral", out: "brand", delivered: "success" } as const;

/**
 * Um pedido da rota. Endereço, telefone e o que cobrar na porta ficam à vista; "Saiu para entrega" e "Entregue" são marcações do
 * banco (o pedido anda pela mesma máquina de estados de sempre). O aviso ao cliente é um link `wa.me`: quem revê e envia é a
 * pessoa da loja, no próprio WhatsApp. Nada é enviado por aqui.
 */
export function RouteOrderCard({ order, canAct, canConfirmPayment }: { order: RouteOrder; canAct: boolean; canConfirmPayment: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const stage = routeStage(order);
  const collect = amountToCollect(order);
  const lines = routeAddressLines(order.address);
  const slot = routeSlotLabel(order);
  const tel = routeTelHref(order.customerPhone);
  const noticeStage = stage === "out" ? "out" : stage === "delivered" ? "delivered" : null;
  const notice = noticeStage ? routeWhatsappLink(order, noticeStage) : null;

  const run = (action: () => Promise<RouteActionResult>) =>
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        setError(null);
        router.refresh();
      } else setError(result.error);
    });

  return (
    <li className="flex flex-col gap-3 rounded-panel border border-line bg-panel p-4" data-stage={stage} data-testid={`route-order-${order.orderNumber}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="break-words font-headline text-headline-sm text-fg">{order.customerName}</p>
          <p className="font-body text-body-sm text-fg-muted">
            Pedido {order.orderNumber}
            {slot ? ` · ${slot}` : ""}
          </p>
        </div>
        <StatusBadge badge={stage} tone={STAGE_TONE[stage]}>
          {STAGE_LABEL[stage]}
        </StatusBadge>
      </div>

      <div className="flex flex-col gap-1">
        {lines ? (
          <p className="break-words font-body text-body-md text-fg" data-testid="route-address">
            {lines.street ? <span className="block">{lines.street}</span> : null}
            {lines.area ? <span className="block text-fg-muted">{lines.area}</span> : null}
          </p>
        ) : (
          <p className="font-body text-body-md text-fg-muted">Endereço não informado neste pedido.</p>
        )}
        <p className="font-body text-body-md text-fg" data-testid="route-phone">
          {tel ? (
            <a className="inline-flex min-h-11 items-center underline underline-offset-2" href={tel}>
              {routePhoneLabel(order.customerPhone)}
            </a>
          ) : (
            <span className="text-fg-muted">{order.customerPhone || "Sem telefone"}</span>
          )}
        </p>
      </div>

      {collect ? (
        <p className="rounded-button border border-warning/40 bg-warning-bg px-3 py-2 font-body text-body-md text-warning" data-testid="route-collect">
          Cobrar na entrega: <strong>{formatPrice(collect.amount)}</strong> ({collect.method === "cash" ? "dinheiro" : "cartão na maquininha"})
          {collect.changeFor !== null && collect.changeBack !== null ? ` · troco para ${formatPrice(collect.changeFor)}: levar ${formatPrice(collect.changeBack)}` : ""}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        {canAct && stage === "waiting" ? (
          <button className={buttonClassName({ variant: "primary" })} aria-busy={pending} disabled={pending} onClick={() => run(() => markOutForDeliveryAction(order.id))} type="button">
            {pending ? "Salvando…" : "Saiu para entrega"}
          </button>
        ) : null}
        {canAct && stage === "out" ? (
          collect ? (
            canConfirmPayment ? (
              <button className={buttonClassName({ variant: "primary" })} aria-busy={pending} disabled={pending} onClick={() => run(() => markDeliveredAction(order.id, { receivedPayment: true }))} type="button">
                {pending ? "Salvando…" : `Entregue e recebido ${formatPrice(collect.amount)}`}
              </button>
            ) : (
              <p className="font-body text-body-sm text-fg-muted" data-testid="route-needs-payments">
                Quem confirma o recebimento precisa da permissão de pagamentos para marcar esta entrega.
              </p>
            )
          ) : (
            <button className={buttonClassName({ variant: "primary" })} aria-busy={pending} disabled={pending} onClick={() => run(() => markDeliveredAction(order.id))} type="button">
              {pending ? "Salvando…" : "Entregue"}
            </button>
          )
        ) : null}
        {notice && noticeStage ? (
          <a className={buttonClassName({ variant: "secondary" })} href={notice} rel="noopener noreferrer" target="_blank">
            {noticeStage === "out" ? "Avisar no WhatsApp que saiu" : "Avisar no WhatsApp que entregou"}
          </a>
        ) : stage !== "waiting" ? (
          <p className="font-body text-body-sm text-fg-muted">Sem WhatsApp válido para avisar o cliente.</p>
        ) : null}
        <Link className="inline-flex min-h-11 items-center font-label text-label-md text-accent-fg underline underline-offset-2" href={`/painel/pedidos/${order.id}`}>
          Ver pedido
        </Link>
      </div>

      {error ? (
        <p className="font-body text-body-sm text-critical" data-testid="route-error" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}
