import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ConfirmExternalPaymentDialog } from "@/components/painel/confirm-external-payment-dialog";
import { OrderOriginBadge } from "@/components/painel/order-origin-badge";
import { OrderStatusBadge } from "@/components/painel/order-status-badge";
import { OrderStatusForm } from "@/components/painel/order-status-form";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { PaymentStatusBadge } from "@/components/painel/payment-status-badge";
import { SaleProfitBlock } from "@/components/painel/sale-profit";
import { getStoreAddress } from "@/features/checkout/store-address";
import { getOrderPackages } from "@/features/fulfillment/fulfillment-data";
import { PaidAfterCancelAlert } from "@/components/painel/paid-after-cancel";
import { isPaidAfterCancel, paidAfterCancelTiming } from "@/features/orders/paid-after-cancel";
import { FULFILLMENT_STATUS_LABELS, METHOD_LABELS, ORDER_HISTORY_LABELS, PACKAGE_STATUS_LABELS } from "@/features/fulfillment/fulfillment-schema";
import { getSaleProfit } from "@/features/margin/sale-profit";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getCustomerWhatsappLink } from "@/features/orders/customer-whatsapp-link";
import { getOrderDetail, getSiteOrderFinanceState } from "@/features/orders/data";
import {
  getPaymentMethodLabel,
  ORDER_SOURCE_LABELS,
  REQUESTED_PAYMENT_METHOD_LABELS,
  type PaymentStatus,
} from "@/features/orders/schema";
import { formatPrice } from "@/features/products/format-price";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";
import { upToBusinessDays } from "@/lib/br/business-days";
import { recordedDeliveryLabel, recordedScheduleLabel, recordedShippingDisplay } from "@/lib/orders/recorded-shipping";
import { readOrderSchedule } from "@/features/shipping/order-schedule";
import { readOrderZoneName } from "@/features/shipping/order-zone";
import { Icon } from "@/components/ui/icon";

export const metadata: Metadata = { title: "Detalhe do pedido" };

interface PageProps {
  params: Promise<{ id: string }>;
}

const AUDIT_ACTION_LABELS: Record<string, string> = {
  ORDER_CREATED: "Pedido criado",
  ORDER_STATUS_CHANGED: "Status alterado",
  ORDER_PAYMENT_CONFIRMED: "Pagamento confirmado",
  ...ORDER_HISTORY_LABELS,
};

/**
 * Fase D2-B.3 — texto do bloco de pagamento, condicional ao método/canal.
 * Nunca afirma "aprovado/confirmado" para um pagamento externo que ainda
 * não foi confirmado manualmente pelo lojista — o pedido continua
 * `payment_status='EXTERNAL'` até essa confirmação existir.
 */
function externalPaymentCopy(method: "pix" | "cash" | "card" | null, status: string): string | null {
  if (status === "APPROVED") return "Pagamento confirmado.";
  if (method === "pix") return "Pagamento externo — aguardando confirmação.";
  if (method === "card") return "Pagamento informado pelo cliente — confirmação manual necessária.";
  if (method === "cash") return "Pagamento em dinheiro — aguardando confirmação.";
  return "Pagamento externo — aguardando confirmação.";
}

/** `/painel/pedidos/[id]` (Etapa 13, estendido na Fase D2-B.3) — detalhe real, itens/frete/pagamento sempre a partir do snapshot já persistido (order_items, orders.shipping_*), nunca reconstruído a partir do catálogo atual. */
export default async function PedidoDetalhePage({ params }: PageProps) {
  const { id } = await params;
  const supabase = await createSupabaseServerClient();

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const [{ data: canView }, { data: canUpdate }, { data: canViewPayment }, { data: canViewMargin }, { data: canManageMargin }, { data: canViewFiscal }, { data: canViewCustomers }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "orders.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "orders.update" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "payments.view" }),
    // JON-259: o lucro da venda só aparece para quem vê a margem.
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "margin.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "margin.manage" }),
    // JON-266 F: links de contexto (nota fiscal e cliente) só para quem pode abrir o destino.
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "fiscal.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "customers.view" }),
  ]);

  if (!canView) {
    return (
      <div className="mx-auto flex max-w-[960px] flex-col gap-8">
        <h1 className="font-headline text-headline-md text-on-surface">Pedido</h1>
        <PanelEmptyState description="Sua função não tem acesso à visualização de pedidos." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  // id é sempre escopado por (tenant_id, id) dentro de getOrderDetail —
  // um pedido de outro tenant nunca é encontrado, mesmo com o id certo
  // (tenant hopping bloqueado por construção, não só por RLS).
  const order = await getOrderDetail(tenant.id, id);
  if (!order) notFound();

  type PaymentRow = { provider: string; status: string; method: string | null; paid_at: string | null };
  // D3.1 §10: modalidade snapshotada no pedido decide o que mostrar —
  // nunca reconstruído a partir da configuração atual da loja.
  const isPickupOrder = order.shipping_provider === "pickup";
  // JON-222 rev4 (vercel react-best-practices, async-parallel): pagamento,
  // endereço da loja e pacotes não dependem um do outro; antes eram três
  // esperas em série.
  const paidAfterCancel = isPaidAfterCancel(order);
  const shippingDisplay = recordedShippingDisplay({ shippingTotal: order.shipping_total, shippingMethod: order.shipping_method }, "merchant", formatPrice);
  const [shippingZone, deliverySchedule, payment, storeAddress, shipment, financeState, saleProfit, fiscalDocId, customerId] = await Promise.all([
    readOrderZoneName(supabase, tenant.id, order.id),
    readOrderSchedule(supabase, tenant.id, order.id),
    canViewPayment && order.payment_channel === "gateway"
      ? supabase
          .from("payments")
          .select("provider, status, method, paid_at")
          .eq("tenant_id", tenant.id)
          .eq("order_id", id)
          .maybeSingle()
          .then(({ data }) => data as PaymentRow | null)
      : Promise.resolve(null),
    isPickupOrder ? getStoreAddress(tenant.id) : Promise.resolve(null),
    getOrderPackages(tenant.id, id),
    // JON-222 rev4b: o aviso diz o que está no financeiro pelo título real, não pela ordem dos fatos.
    paidAfterCancel ? getSiteOrderFinanceState(tenant.id, id) : Promise.resolve(null),
    canViewMargin ? getSaleProfit(tenant.id, { type: "site_order", id }) : Promise.resolve(null),
    canViewFiscal
      ? supabase
          .from("fiscal_documents")
          .select("id")
          .eq("tenant_id", tenant.id)
          .eq("source_type", "site_order")
          .eq("source_id", id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle()
          .then(({ data }) => (data?.id as string | undefined) ?? null)
      : Promise.resolve(null),
    canViewCustomers
      ? supabase
          .from("orders")
          .select("customer_id")
          .eq("tenant_id", tenant.id)
          .eq("id", id)
          .maybeSingle()
          .then(({ data }) => (data?.customer_id as string | null | undefined) ?? null)
      : Promise.resolve(null),
  ]);

  // Fase D2-B.3 §1 — decisão de produto: interseção orders.update E
  // payments.view, nunca uma OU outra sozinha. O botão só aparece quando
  // a confirmação ainda faz sentido (external + EXTERNAL) — a função no
  // servidor (confirm_external_payment) reexige tudo isso de novo.
  const canConfirmPayment = Boolean(canUpdate) && Boolean(canViewPayment);
  const showConfirmButton = order.payment_channel === "external" && order.payment_status === "EXTERNAL" && canConfirmPayment;

  const whatsappLink = getCustomerWhatsappLink(order.order_number, order.customer_name, order.customer_phone);

  return (
    <div className="mx-auto flex max-w-[960px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/pedidos">
          ← Pedidos
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-headline text-headline-md text-on-surface">Pedido {order.order_number}</h1>
            <p className="mt-1 font-body text-body-sm text-on-surface-variant">
              {formatBrasilia(order.created_at, "dateTime")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <OrderOriginBadge source={order.order_source} />
            <OrderStatusBadge status={order.status} />
          </div>
        </div>
      </div>

      {paidAfterCancel ? (
        <PaidAfterCancelAlert
          amountLabel={formatPrice(order.total)}
          finance={financeState}
          timing={paidAfterCancelTiming(order.history, payment?.paid_at)}
          viaGateway={order.payment_channel === "gateway"}
        />
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-6 lg:col-span-2">
          <section className="rounded-panel border border-line bg-raised p-4 md:p-6">
            <h2 className="mb-4 font-headline text-headline-sm text-on-surface">Itens do pedido</h2>
            <div className="flex flex-col gap-3">
              {order.items.map((item) => (
                <div className="flex items-start justify-between gap-3" key={item.id}>
                  <div className="min-w-0">
                    <p className="truncate font-body text-body-sm text-on-surface">{item.product_name}</p>
                    {item.variant_label ? (
                      <p className="truncate font-body text-body-sm text-on-surface-variant">{item.variant_label}</p>
                    ) : null}
                    <p className="font-body text-body-sm text-on-surface-variant">
                      {item.quantity} × {formatPrice(item.unit_price)}
                    </p>
                  </div>
                  <p className="whitespace-nowrap font-label text-label-sm text-on-surface">{formatPrice(item.subtotal)}</p>
                </div>
              ))}
            </div>
            <div className="mt-4 flex flex-col gap-1.5 border-t border-line pt-4 font-body text-body-sm text-on-surface-variant">
              <div className="flex items-center justify-between">
                <span>Subtotal</span>
                <span>{formatPrice(order.subtotal)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>Frete</span>
                <span data-testid="order-shipping-total">{shippingDisplay.shippingText}</span>
              </div>
              {order.discount_total > 0 ? (
                <div className="flex items-center justify-between">
                  <span>Desconto</span>
                  <span>-{formatPrice(order.discount_total)}</span>
                </div>
              ) : null}
              <div className="flex items-center justify-between pt-2 font-label text-label-lg text-on-surface">
                <span data-testid="order-total-label">{shippingDisplay.totalLabel}</span>
                <span>{formatPrice(order.total)}</span>
              </div>
            </div>
          </section>

          {saleProfit ? (
            <SaleProfitBlock
              canManage={Boolean(canManageMargin)}
              pendingHint={order.payment_status === "APPROVED" ? "Esta venda ainda não tem o lucro calculado." : "O lucro aparece quando o pagamento for confirmado."}
              retryHref={`/painel/pedidos/${order.id}`}
              view={saleProfit}
            />
          ) : null}

          <section className="rounded-panel border border-line bg-raised p-4 md:p-6">
            <h2 className="mb-4 font-headline text-headline-sm text-on-surface">Cliente e entrega</h2>
            <dl className="grid grid-cols-1 gap-3 font-body text-body-sm sm:grid-cols-2">
              <div>
                <dt className="text-on-surface-variant">Origem</dt>
                <dd className="text-on-surface">{ORDER_SOURCE_LABELS[order.order_source]}</dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Nome</dt>
                <dd className="text-on-surface">{order.customer_name}</dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">E-mail</dt>
                <dd className="text-on-surface">{order.customer_email}</dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Telefone</dt>
                <dd className="flex flex-wrap items-center gap-2 text-on-surface">
                  {order.customer_phone}
                  {whatsappLink ? (
                    <a
                      className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 font-label text-label-sm text-on-surface transition-colors hover:border-fg-muted"
                      href={whatsappLink}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      <Icon name="chat" size={16} />
                      Conversar no WhatsApp
                    </a>
                  ) : null}
                </dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Modalidade de frete</dt>
                <dd className="text-on-surface">
                  {order.shipping_method
                    ? `${isPickupOrder ? "Retirada na loja" : "Entrega"}: ${recordedDeliveryLabel(order.shipping_method, shippingZone)}${order.shipping_estimated_days ? ` — ${upToBusinessDays(order.shipping_estimated_days)}` : ""}`
                    : "Não informada"}
                </dd>
              </div>
              {deliverySchedule ? (
                <div>
                  <dt className="text-on-surface-variant">Entrega agendada</dt>
                  <dd className="text-on-surface" data-testid="order-delivery-schedule">{recordedScheduleLabel(deliverySchedule)}</dd>
                </div>
              ) : null}
              <div className="sm:col-span-2">
                <dt className="text-on-surface-variant">{isPickupOrder ? "Endereço de retirada" : "Endereço de entrega"}</dt>
                <dd className="text-on-surface">
                  {isPickupOrder ? (
                    storeAddress ? (
                      <>
                        {storeAddress.street}, {storeAddress.number}
                        {storeAddress.complement ? ` — ${storeAddress.complement}` : ""}
                        <br />
                        {storeAddress.neighborhood}, {storeAddress.city} - {storeAddress.state}
                        <br />
                        CEP {storeAddress.zip}
                      </>
                    ) : (
                      "Endereço da loja não configurado."
                    )
                  ) : order.shipping_address ? (
                    <>
                      {order.shipping_address.street}, {order.shipping_address.number}
                      {order.shipping_address.complement ? ` — ${order.shipping_address.complement}` : ""}
                      <br />
                      {order.shipping_address.neighborhood}, {order.shipping_address.city} - {order.shipping_address.state}
                      <br />
                      CEP {order.shipping_address.zip}
                    </>
                  ) : (
                    "Não informado."
                  )}
                </dd>
              </div>
            </dl>
          </section>

          {fiscalDocId || customerId ? (
            <section aria-label="Relacionados a este pedido" className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-panel border border-line bg-raised p-4 md:p-6" data-testid="order-related">
              <h2 className="font-headline text-headline-sm text-on-surface">Relacionados</h2>
              {fiscalDocId ? (
                <Link className="font-label text-label-md text-primary hover:underline" href={`/painel/fiscal/${fiscalDocId}`}>
                  Ver nota fiscal
                </Link>
              ) : null}
              {customerId ? (
                <Link className="font-label text-label-md text-primary hover:underline" href={`/painel/clientes/${customerId}`}>
                  Ver cliente
                </Link>
              ) : null}
            </section>
          ) : null}

          {shipment ? (
            <section className="rounded-panel border border-line bg-raised p-4 md:p-6" data-testid="order-fulfillment">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-headline text-headline-sm text-on-surface">Expedição · {FULFILLMENT_STATUS_LABELS[shipment.status]}</h2>
                <Link className="font-label text-label-md text-primary hover:underline" href={`/painel/expedicao/${shipment.id}`}>
                  Abrir expedição
                </Link>
              </div>
              <ul className="flex flex-col gap-1">
                {shipment.packages.map((p) => (
                  <li className="font-body text-body-sm text-on-surface" key={p.number}>
                    Volume {p.number} · {METHOD_LABELS[p.method]} · {PACKAGE_STATUS_LABELS[p.status]}
                    {p.tracking_code ? ` · ${p.carrier ?? ""} ${p.tracking_code}` : ""}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="rounded-panel border border-line bg-raised p-4 md:p-6">
            <h2 className="mb-4 font-headline text-headline-sm text-on-surface">Histórico</h2>
            {order.history.length === 0 ? (
              <p className="font-body text-body-sm text-on-surface-variant">Nenhum evento registrado ainda.</p>
            ) : (
              <ol className="flex flex-col gap-3">
                {order.history.map((entry) => (
                  <li className="flex flex-col gap-0.5 border-l-2 border-line pl-3" key={entry.id}>
                    <span className="font-label text-label-sm text-on-surface">
                      {AUDIT_ACTION_LABELS[entry.action] ?? entry.action}
                      {entry.after && typeof entry.after.status === "string" ? ` — ${entry.after.status}` : ""}
                    </span>
                    <span className="font-body text-body-sm text-on-surface-variant">
                      {formatBrasilia(entry.created_at, "dateTime")}
                    </span>
                    {entry.after && typeof entry.after.package === "number" ? (
                      <span className="font-body text-body-sm text-on-surface-variant">
                        Volume {entry.after.package}
                        {typeof entry.after.tracking_code === "string" ? ` · ${entry.after.carrier ?? ""} ${entry.after.tracking_code}` : ""}
                        {typeof entry.after.person === "string" ? ` · retirado por ${entry.after.person}` : ""}
                      </span>
                    ) : null}
                    {entry.after && typeof entry.after.note === "string" ? (
                      <span className="font-body text-body-sm text-on-surface-variant">Nota: {entry.after.note}</span>
                    ) : null}
                    {entry.reason ? (
                      <span className="font-body text-body-sm text-on-surface-variant">Motivo: {entry.reason}</span>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>

        <div className="flex flex-col gap-6">
          <section className="rounded-panel border border-line bg-raised p-4 md:p-6">
            <h2 className="mb-4 font-headline text-headline-sm text-on-surface">Pagamento</h2>
            <dl className="flex flex-col gap-2 font-body text-body-sm">
              <div className="flex items-center justify-between">
                <dt className="text-on-surface-variant">Método</dt>
                <dd className="text-on-surface">{getPaymentMethodLabel(order)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-on-surface-variant">Canal</dt>
                <dd className="text-on-surface">{order.payment_channel === "gateway" ? "Gateway" : "Externo"}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-on-surface-variant">Status</dt>
                <dd>
                  <PaymentStatusBadge status={order.payment_status as PaymentStatus} />
                </dd>
              </div>
            </dl>

            <div className="mt-2 flex flex-col gap-2 font-body text-body-sm">
              {order.payment_channel === "external" ? (
                <p className="mt-1 font-body text-body-sm text-on-surface-variant">
                  {externalPaymentCopy(order.requested_payment_method, order.payment_status)}
                </p>
              ) : null}

              {order.requested_payment_method === "cash" ? (
                <div className="mt-2 flex flex-col gap-1 rounded-lg border border-line bg-panel p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-on-surface-variant">Total</span>
                    <span className="text-on-surface">{formatPrice(order.total)}</span>
                  </div>
                  {order.cash_change_for !== null ? (
                    <>
                      <div className="flex items-center justify-between">
                        <span className="text-on-surface-variant">Cliente paga</span>
                        <span className="text-on-surface">{formatPrice(order.cash_change_for)}</span>
                      </div>
                      <div className="flex items-center justify-between font-label">
                        <span className="text-on-surface-variant">Troco</span>
                        <span className="text-on-surface">{formatPrice(order.cash_change_for - order.total)}</span>
                      </div>
                    </>
                  ) : (
                    <p className="text-on-surface-variant">Sem troco — cliente paga o valor exato.</p>
                  )}
                </div>
              ) : null}

              {order.requested_payment_method === "card" && order.payment_channel === "external" ? (
                <p className="mt-1 font-body text-body-sm text-on-surface-variant">
                  Preferência informada: {REQUESTED_PAYMENT_METHOD_LABELS.card}. Este painel não processa cartão neste fluxo.
                </p>
              ) : null}

            </div>

            {payment ? (
              <dl className="mt-2 flex flex-col gap-2 font-body text-body-sm">
                  <div className="mt-2 flex items-center justify-between border-t border-line pt-2">
                    <dt className="text-on-surface-variant">Provedor</dt>
                    <dd className="text-on-surface">{payment.provider}</dd>
                  </div>
                  {payment.method ? (
                    <div className="flex items-center justify-between">
                      <dt className="text-on-surface-variant">Método (gateway)</dt>
                      <dd className="text-on-surface">{payment.method}</dd>
                    </div>
                  ) : null}
                  {payment.paid_at ? (
                    <div className="flex items-center justify-between">
                      <dt className="text-on-surface-variant">Pago em</dt>
                      <dd className="text-on-surface">{formatBrasilia(payment.paid_at, "dateTime")}</dd>
                    </div>
                  ) : null}
              </dl>
            ) : null}

            {showConfirmButton ? (
              <div className="mt-4">
                <ConfirmExternalPaymentDialog orderId={order.id} />
              </div>
            ) : null}
          </section>

          {order.internal_note ? (
            <section className="rounded-panel border border-line bg-raised p-4 md:p-6">
              <h2 className="mb-2 font-headline text-headline-sm text-on-surface">Nota interna</h2>
              <p className="font-body text-body-sm text-on-surface-variant">{order.internal_note}</p>
              <p className="mt-2 font-body text-body-sm text-fg-muted">Visível só para a equipe da loja.</p>
            </section>
          ) : null}

          {canUpdate ? (
            <section className="rounded-panel border border-line bg-raised p-4 md:p-6">
              <h2 className="mb-4 font-headline text-headline-sm text-on-surface">Avançar status</h2>
              <OrderStatusForm currentStatus={order.status} orderId={order.id} secondary={showConfirmButton} />
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
