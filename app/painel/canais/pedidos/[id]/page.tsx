import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { LineLinker } from "@/components/painel/channel-stock/line-linker";
import { ReprocessOrderButton, ReviewDecision } from "@/components/painel/channel-stock/order-stock-actions";
import { StockBadge } from "@/components/painel/channel-stock/stock-badge";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { SaleProfitBlock } from "@/components/painel/sale-profit";
import { getSaleProfit } from "@/features/margin/sale-profit";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { formatPrice } from "@/features/products/format-price";
import { CHANNEL_LABELS, VEXO_STATUS_LABELS } from "@/features/sales-channels/schema";
import { getChannelOrderDetail } from "@/features/sales-channels/stock-data";
import {
  canRestockFromReview,
  CHANNEL_LINE_STATUS_LABELS,
  describeChannelStockEvent,
  describeChannelStockReason,
  MOVEMENT_REASON_LABELS,
  SHIPMENT_STATUS_LABELS,
} from "@/features/sales-channels/stock-schema";
import { MERCADO_LIVRE_STATUS_LABELS } from "@/lib/sales-channels/mercadolivre/mapper";
import { SHOPEE_STATUS_LABELS } from "@/lib/sales-channels/shopee/mapper";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Pedido do canal — Only Seller" };

interface PageProps {
  params: Promise<{ id: string }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  return formatBrasilia(value, "dateTime");
}

const LINE_STYLES: Record<string, string> = {
  waiting: "text-on-surface-variant",
  pending: "text-warning",
  applied: "text-success",
  reversed: "text-blue-500",
};

export default async function PedidoDoCanalPage({ params }: PageProps) {
  const { id } = await params;
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }, { data: canViewMargin }, { data: canManageMargin }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "sales_channels.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "sales_channels.manage" }),
    // JON-273: o lucro da venda de marketplace só aparece para quem vê a margem (igual ao site e ao balcão).
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "margin.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "margin.manage" }),
  ]);
  if (!canView) {
    return (
      <div className="flex flex-col gap-8">
        <h1 className="font-headline text-headline-md text-on-surface">Pedido do canal</h1>
        <PanelEmptyState description="Sua função não tem acesso aos pedidos dos canais de venda." icon="lock" title="Sem permissão" />
      </div>
    );
  }
  if (!UUID.test(id)) notFound();
  const order = await getChannelOrderDetail(tenant.id, id);
  if (!order) notFound();

  const statusLabels: Record<string, string> =
    order.channel === "mercadolivre" ? MERCADO_LIVRE_STATUS_LABELS : order.channel === "shopee" ? SHOPEE_STATUS_LABELS : {};
  const externalLabel = statusLabels[order.externalStatus] ?? order.externalStatus;
  const reasonText = describeChannelStockReason(order.stockReason);
  const lineById = new Map(order.lines.map((l) => [l.id, l]));
  const actionable = order.stockStatus === "pending" || order.stockStatus === "error";
  const saleProfit = canViewMargin ? await getSaleProfit(tenant.id, { type: "channel_order", id: order.id }) : null;
  const paidInChannel = order.vexoStatus !== null && ["PAID", "PREPARING", "SHIPPED", "DELIVERED"].includes(order.vexoStatus);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-md text-primary underline-offset-4 hover:underline" href="/painel/pedidos?canal=marketplaces">
          Voltar aos pedidos dos canais
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">
          Pedido {CHANNEL_LABELS[order.channel]} {order.externalOrderId}
        </h1>
        <p className="font-body text-body-md text-on-surface-variant">
          {order.externalPackId ? `Pacote ${order.externalPackId} · ` : ""}
          Criado em {formatDateTime(order.orderedAt)} · Confirmado no canal em {formatDateTime(order.closedAt)}
          {order.totalAmount !== null ? ` · ${order.currency && order.currency !== "BRL" ? `${order.currency} ${order.totalAmount.toFixed(2)}` : formatPrice(order.totalAmount)}` : ""}
        </p>
      </div>

      {saleProfit ? (
        <SaleProfitBlock
          canManage={Boolean(canManageMargin)}
          pendingHint={paidInChannel ? "Esta venda ainda não tem o lucro calculado." : "O lucro aparece quando o canal confirmar o pedido como pago."}
          retryHref={`/painel/canais/pedidos/${order.id}`}
          view={saleProfit}
        />
      ) : null}

      <section aria-labelledby="estoque-titulo" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-2">
            <h2 className="font-headline text-title-lg text-on-surface" id="estoque-titulo">
              Estoque local
            </h2>
            <StockBadge status={order.stockStatus} />
            {reasonText ? (
              <p className="max-w-2xl font-body text-body-sm text-on-surface" data-testid="stock-reason">
                {reasonText}
              </p>
            ) : null}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-body text-body-sm">
            <dt className="text-on-surface-variant">Status no canal</dt>
            <dd className="text-on-surface" data-testid="external-status">
              {externalLabel}
              {order.externalStatusDetail ? ` (${order.externalStatusDetail})` : ""}
            </dd>
            <dt className="text-on-surface-variant">Status Only Seller</dt>
            <dd className="text-on-surface">{order.vexoStatus ? VEXO_STATUS_LABELS[order.vexoStatus] : "Sem correspondência"}</dd>
            <dt className="text-on-surface-variant">Envio</dt>
            <dd className="text-on-surface">
              {order.shipmentStatus ? (SHIPMENT_STATUS_LABELS[order.shipmentStatus] ?? order.shipmentStatus) : "Não consultado"}
              {order.shipmentShippedAt ? ` · saiu em ${formatDateTime(order.shipmentShippedAt)}` : ""}
            </dd>
          </dl>
        </div>

        {order.stockStatus === "review" && canManage ? (
          <div className="flex flex-col gap-3 rounded-lg border border-error/30 bg-error-container/10 p-4">
            <p className="font-body text-body-sm text-on-surface">
              Decida o que fazer com o estoque desta venda. Devolver só é possível quando o pedido não consta como pago no canal ou quando houve
              devolução registrada.
            </p>
            <ReviewDecision canRestock={canRestockFromReview(order) && order.movements.some((m) => m.kind === "sale")} orderId={order.id} />
          </div>
        ) : null}
        {order.reviewResolvedAt ? (
          <p className="font-body text-body-sm text-on-surface-variant">
            Revisão resolvida em {formatDateTime(order.reviewResolvedAt)} por {order.reviewResolvedByName ?? "—"}:{" "}
            {order.reviewDecision === "restock" ? "devolvido ao estoque" : "baixa mantida"}.
          </p>
        ) : null}
        {canManage && actionable ? <ReprocessOrderButton orderId={order.id} /> : null}
        {!canManage ? <p className="font-body text-body-sm text-on-surface-variant">Sua função pode ver o estoque deste pedido, mas não vincular nem reprocessar.</p> : null}
      </section>

      <section aria-labelledby="itens-titulo" className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface" id="itens-titulo">
          Itens do pedido
        </h2>
        {order.lines.length === 0 ? <p className="font-body text-body-sm text-on-surface-variant">O canal não enviou itens identificáveis.</p> : null}
        <ul className="flex flex-col gap-3">
          {order.lines.map((line) => (
            <li className="flex flex-col gap-3 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4" data-testid="channel-line" key={line.id}>
              <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="font-body text-body-md text-on-surface">
                    {line.quantity}× {line.title}
                  </p>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    {[line.variationLabel, line.sellerSku ? `SKU ${line.sellerSku}` : null, `Anúncio ${line.externalItemId}`, line.externalVariationId ? `Variação ${line.externalVariationId}` : "Sem variação"]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {!line.present ? <p className="font-body text-body-sm text-error">Este item não aparece mais no pedido do canal.</p> : null}
                </div>
                <span className={`font-label text-label-md ${LINE_STYLES[line.status] ?? ""}`} data-testid="line-status">
                  {CHANNEL_LINE_STATUS_LABELS[line.status] ?? line.status}
                </span>
              </div>
              {line.reason ? <p className="font-body text-body-sm text-on-surface">{describeChannelStockReason(line.reason)}</p> : null}
              <p className="font-body text-body-sm text-on-surface-variant" data-testid="line-link">
                {line.link
                  ? `Vinculado a ${line.link.productName ?? "produto"}${line.link.variantLabel ? ` — ${line.link.variantLabel}` : ""} · confirmado por ${line.link.confirmedByName ?? "—"} em ${formatDateTime(line.link.confirmedAt)}`
                  : "Sem vínculo com o catálogo."}
              </p>
              {canManage && line.present && line.status !== "applied" && line.status !== "reversed" ? (
                <LineLinker hasLink={Boolean(line.link)} lineId={line.id} lineTitle={line.title} orderId={order.id} sellerSku={line.sellerSku} />
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="movimentos-titulo" className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface" id="movimentos-titulo">
          Movimentações de estoque
        </h2>
        {order.movements.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Este pedido não movimentou o estoque.</p>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="movements">
            {order.movements.map((m) => (
              <li className="flex flex-col gap-1 rounded-lg border border-surface-container-highest bg-surface-container-lowest p-3 sm:flex-row sm:items-center sm:justify-between" key={m.id}>
                <span className="font-body text-body-sm text-on-surface">
                  {m.kind === "sale" ? "−" : "+"}
                  {m.quantity} {m.productName}
                  {m.variantLabel ? ` — ${m.variantLabel}` : ""} · {MOVEMENT_REASON_LABELS[m.reason] ?? m.reason}
                  {m.stockTracked ? "" : " (produto sem controle de estoque)"}
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  {formatDateTime(m.createdAt)}
                  {m.createdByName ? ` · ${m.createdByName}` : ""}
                  {lineById.get(m.lineId) ? ` · anúncio ${lineById.get(m.lineId)!.externalItemId}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {order.events.length > 0 ? (
        <section aria-labelledby="eventos-titulo" className="flex flex-col gap-3">
          <h2 className="font-headline text-title-lg text-on-surface" id="eventos-titulo">
            Eventos para conciliação
          </h2>
          <ul className="flex flex-col gap-2">
            {order.events.map((e) => (
              <li className="font-body text-body-sm text-on-surface" key={`${e.kind}-${e.createdAt}`}>
                {formatDateTime(e.createdAt)} · {describeChannelStockEvent(e.kind)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
