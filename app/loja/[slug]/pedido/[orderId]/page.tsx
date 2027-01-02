import type { Metadata } from "next";
import Link from "next/link";

import { OrderSummary } from "@/components/storefront/order-summary";
import { StorefrontContact } from "@/components/storefront/storefront-contact";
import { OrderTimeline } from "@/components/storefront/order-timeline";
import { getBuyerOrderTimeline } from "@/features/orders/buyer-timeline";
import { buildOrderHeadline, isAwaitingStore } from "@/features/orders/order-headline";
import { isPayNowEligible } from "@/features/checkout/pay-now-eligibility";
import { PayNowButton } from "@/components/storefront/pay-now-button";
import { PixPaymentPanel } from "@/components/storefront/pix-payment-panel";
import { StorefrontEmptyState } from "@/components/storefront/storefront-empty-state";
import { StorefrontNotFound } from "@/components/storefront/storefront-not-found";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { normalizeOrderAccessToken, verifyOrderAccess } from "@/features/checkout/order-access";
import { getOrderConfirmation } from "@/features/checkout/order-confirmation";
import { formatPrice } from "@/features/products/format-price";
import { getPixPaymentDetails } from "@/features/checkout/pix-payment";
import { getStoreAddress } from "@/features/checkout/store-address";
import { getWhatsappOrderLink } from "@/features/checkout/whatsapp-link";
import { isPaymentGatewayConnected } from "@/features/payments/checkout";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { getStorefrontCategories, hasStorefrontPromotions } from "@/features/storefront/catalog";
import { isBuyerOrdersEnabled } from "@/features/buyer-orders/availability";
import { storefrontStoreFromTenant, unconfiguredStorefrontStore } from "@/features/storefront/store-identity";
import { ORDER_ACCESS_QUERY_PARAM } from "@/lib/security/order-access-token";
import type { RequestedPaymentMethod } from "@/lib/whatsapp/message";
import { upToBusinessDays } from "@/lib/br/business-days";
import { recordedDeliveryLabel, recordedScheduleLabel, recordedShippingDisplay } from "@/lib/orders/recorded-shipping";
import { IconCore as Icon } from "@/components/ui/icon-core";

export const dynamic = "force-dynamic";

// O título da aba não afirma o estado: a página serve do pedido recém-criado ao entregue ou cancelado.
export const metadata: Metadata = { title: "Acompanhe seu pedido", robots: { index: false, follow: false } };

interface PageProps {
  params: Promise<{ slug: string; orderId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Nunca assumir pago só porque o cliente voltou para esta página
 * (prompt Etapa 11 §9/§18) — sempre o status real, lido do banco
 * (`get_order_confirmation`, atualizado só pelo webhook).
 */
const PAYMENT_STATUS_COPY: Record<
  "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "REFUNDED" | "EXTERNAL",
  { icon: string; label: string; description: string }
> = {
  PENDING: {
    icon: "hourglass_top",
    label: "Pagamento pendente",
    description: "Estamos aguardando a confirmação do seu pagamento. Isso pode levar alguns instantes.",
  },
  APPROVED: {
    icon: "check_circle",
    label: "Pagamento aprovado",
    description: "Seu pagamento foi confirmado — o pedido já está sendo preparado.",
  },
  REJECTED: {
    icon: "cancel",
    label: "Pagamento recusado",
    description: "O pagamento não foi aprovado. Você pode tentar novamente pelo carrinho.",
  },
  CANCELLED: {
    icon: "cancel",
    label: "Pagamento cancelado",
    description: "O pagamento foi cancelado.",
  },
  REFUNDED: {
    icon: "replay",
    label: "Pagamento reembolsado",
    description: "O valor deste pedido foi reembolsado.",
  },
  // Fase D2-B — nunca renderizado de fato pelo fluxo normal (pedidos
  // orderSource='whatsapp' usam o ramo dedicado abaixo, não este mapa),
  // mas mantido aqui como fallback seguro caso algum dia um pedido
  // EXTERNAL acabe passando pelo caminho de renderização tradicional.
  EXTERNAL: {
    icon: "chat",
    label: "Pagamento combinado no WhatsApp",
    description: "O pagamento deste pedido é combinado diretamente com a loja.",
  },
};

/** JON-222 — texto quando o "Pagar agora" aparece para uma tentativa que não deu certo. */
const RETRY_PAYMENT_COPY: Partial<Record<string, string>> = {
  REJECTED: "O pagamento não foi aprovado. Seu pedido continua reservado: você pode pagar de novo abaixo.",
  CANCELLED: "O prazo do pagamento venceu ou ele foi cancelado. Seu pedido continua aberto: você pode pagar de novo abaixo.",
};

/**
 * Fase D2-B (revisão final) — copy específica por forma de pagamento
 * (prompt §19): PIX pede o comprovante na conversa, dinheiro reforça o
 * troco informado, cartão só confirma a preferência. Nunca afirma
 * "pagamento aprovado" para nenhum destes — o pedido continua
 * `payment_status='EXTERNAL'`, sempre "aguardando confirmação da loja".
 */
/** Uma frase só no topo do pedido à espera da loja: o próximo passo, com o detalhe da forma de pagamento. */
function whatsappInstructionFor(method: RequestedPaymentMethod, cashChangeFor: number | null, total: number): string {
  if (method === "pix") return "Envie o pedido e o comprovante do Pix pelo WhatsApp para a loja confirmar.";
  if (method === "cash") {
    const brl = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    return cashChangeFor === null
      ? "Envie o pedido pelo WhatsApp para a loja confirmar. Pagamento em dinheiro, sem troco."
      : `Envie o pedido pelo WhatsApp para a loja confirmar. Você vai pagar ${brl(cashChangeFor)} (troco de ${brl(cashChangeFor - total)}).`;
  }
  return "Envie o pedido pelo WhatsApp para a loja confirmar o pagamento com cartão.";
}

function whatsappButtonLabel(method: RequestedPaymentMethod): string {
  return method === "pix" ? "Enviar pedido e comprovante pelo WhatsApp" : "Enviar pedido pelo WhatsApp";
}

export default async function OrderConfirmationPage({ params, searchParams }: PageProps) {
  const [{ slug, orderId }, query] = await Promise.all([params, searchParams]);
  const resolution = await resolveStorefrontTenant(slug);

  if (resolution.status === "not_found") return <StorefrontNotFound />;

  // JON-17 — deliberadamente SEM o bloqueio de billing_blocked das outras
  // rotas do storefront: esta é a página de confirmação de um pedido JÁ
  // FEITO (inclusive o painel de PIX pendente) — mesmo princípio que já
  // mantém updateOrderStatusAction/confirmExternalPaymentAction fora do
  // bloqueio de escrita (proteger o cliente final tem prioridade). Aqui é
  // ainda mais crítico: um PIX pendente nesta página é literalmente o
  // pagamento que pode regularizar a inadimplência do lojista — bloquear
  // o acesso a ela criaria um impasse que a própria página resolveria.
  if (resolution.status === "not_configured") {
    return (
      <StorefrontShell store={unconfiguredStorefrontStore(resolution.name, slug)}>
        <StorefrontEmptyState
          description="O proprietário ainda está configurando esta loja. Volte em breve."
          icon="storefront"
          title="Esta loja ainda está sendo configurada"
        />
      </StorefrontShell>
    );
  }

  const { tenant } = resolution;
  // A prova de posse é verificada ANTES de qualquer leitura do pedido: sem
  // ela (ou com tenant/pedido/expiração adulterados) a resposta é idêntica
  // à de um pedido inexistente — nenhuma consulta, nenhum oráculo. Só quem
  // tem a chave consegue produzir um token "expirado" válido, então essa
  // distinção não revela nada a terceiros.
  const access = verifyOrderAccess(tenant.id, orderId, query[ORDER_ACCESS_QUERY_PARAM]);
  const [order, categories] = await Promise.all([
    access === "valid" ? getOrderConfirmation(tenant.id, orderId) : null,
    getStorefrontCategories(tenant.id),
  ]);

  const store = storefrontStoreFromTenant(tenant, categories.length > 0, await hasStorefrontPromotions(tenant.id), { myOrders: isBuyerOrdersEnabled() });

  if (access === "expired") {
    return (
      <StorefrontShell store={store}>
        <StorefrontEmptyState
          action={
            store.myOrdersHref ? (
              <Link
                className="inline-flex min-h-12 items-center justify-center rounded-lg bg-[var(--store-primary)] px-6 font-label text-label-md text-[var(--store-on-primary)]"
                data-testid="expired-my-orders"
                href={store.myOrdersHref}
              >
                Ver meus pedidos
              </Link>
            ) : undefined
          }
          description={
            store.myOrdersHref
              ? "Por segurança, este link de acompanhamento expirou. Entre em Meus pedidos com o e-mail da compra para ver o pedido de novo."
              : "Por segurança, este link de acompanhamento expirou. Fale com a loja pelos contatos abaixo para consultar o pedido."
          }
          icon="schedule"
          title="Link do pedido expirado"
        />
      </StorefrontShell>
    );
  }

  if (!order) {
    return (
      <StorefrontShell store={store}>
        <StorefrontEmptyState
          description="Não foi possível encontrar este pedido. Use o link completo recebido ao finalizar a compra ou por e-mail."
          icon="search_off"
          title="Pedido não encontrado"
        />
      </StorefrontShell>
    );
  }

  // Fase D2-B — pedido criado pelo fluxo WhatsApp: o link já é montado
  // inteiramente no servidor (features/checkout/whatsapp-link.ts), a
  // partir só de (tenant_id, order_id), e só é alcançado depois da prova
  // de posse assinada já ter sido validada acima. Nunca reconstruído no
  // cliente, nunca passado por querystring.
  const isWhatsappOrder = order.orderSource === "whatsapp";
  // Pedido pelo WhatsApp ainda à espera da loja (mesma regra do Pix): só aí o topo pede a mensagem e mostra o Pix.
  const awaitingStore = isAwaitingStore(order);
  const whatsappLink = awaitingStore ? await getWhatsappOrderLink(tenant.id, orderId) : null;
  const paymentCopy = PAYMENT_STATUS_COPY[order.paymentStatus];
  // JON-222 — pedido online ainda a pagar ganha "Pagar agora" (regra em
  // isPayNowEligible: pendente, recusado, ou pagamento cancelado/vencido com
  // o pedido aberto). Pedido cancelado, aprovado, reembolsado e WhatsApp nunca.
  const accessToken = normalizeOrderAccessToken(query[ORDER_ACCESS_QUERY_PARAM]);
  const canPayNow =
    isPayNowEligible(order) && Boolean(accessToken) && (await isPaymentGatewayConnected(tenant.id));
  // Com o botão, recusado e cancelado dizem que dá para pagar de novo aqui (o carrinho já virou pedido).
  const paymentDescription = canPayNow ? (RETRY_PAYMENT_COPY[order.paymentStatus] ?? paymentCopy.description) : paymentCopy.description;

  // Fase D2-B.2 — QR Code/Copia-e-Cola só fazem sentido para o caminho
  // PIX externo; para outros métodos (dinheiro/cartão) ou o checkout
  // pago (Mercado Pago), `getPixPaymentDetails` nem é chamada.
  const pixPayment = awaitingStore && order.requestedPaymentMethod === "pix" ? await getPixPaymentDetails(tenant.id, orderId) : null;

  // D3.1 §10: modalidade snapshotada no pedido decide o que mostrar aqui
  // — nunca a configuração atual da loja para pedidos antigos (a
  // modalidade/preço/prazo já vieram congelados em shippingMethod/
  // shippingProvider/shippingEstimatedDays via apply_shipping_to_order).
  const isPickupOrder = order.shippingProvider === "pickup";
  const scheduleText = recordedScheduleLabel(order.deliverySchedule ?? null);
  // Depois da prova de posse (acima): mesma credencial da confirmação.
  const [storeAddress, timeline] = await Promise.all([isPickupOrder ? getStoreAddress(tenant.id) : null, getBuyerOrderTimeline(tenant.id, orderId, order)]);
  // Topo conforme o estado real: cancelado, reembolsado, à espera da loja ou a etapa mais recente da linha do tempo.
  const headline = buildOrderHeadline({
    status: order.status,
    paymentStatus: order.paymentStatus,
    orderSource: order.orderSource,
    latestStep: timeline.steps.find((step) => step.latest)?.key ?? null,
    cancelledPayment: timeline.cancelledPayment,
  });

  return (
    <StorefrontShell store={store}>
      <div className="mx-auto flex max-w-container-max flex-col gap-8 px-margin-mobile py-10 md:px-margin-desktop">
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-[var(--store-primary)]">
            <Icon name={headline.icon} size={32} className="text-[var(--store-on-primary)]" />
          </div>
          <h1 className="font-headline text-headline-md text-on-surface">{headline.title}</h1>
          <p className="font-body text-body-md text-on-surface-variant">
            {headline.thanks ? `Obrigado, ${order.customerName}. ` : ""}
            Seu pedido é o <strong>{order.orderNumber}</strong>.
          </p>
          {headline.message ? (
            <p className="font-label text-label-md text-on-surface" data-testid="order-headline-message">
              {headline.message}
            </p>
          ) : awaitingStore && order.requestedPaymentMethod ? (
            <>
              <p className="font-label text-label-md text-on-surface" data-testid="order-next-step">
                {whatsappInstructionFor(order.requestedPaymentMethod, order.cashChangeFor, order.total)}
              </p>
              {whatsappLink ? (
                <a
                  className="mt-2 flex items-center gap-2 rounded-lg bg-[#25D366] px-6 py-3 font-label text-label-md text-[#0B141A] transition-colors hover:bg-[#1FB855]"
                  href={whatsappLink}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <Icon name="chat" size={20} />
                  {whatsappButtonLabel(order.requestedPaymentMethod)}
                </a>
              ) : (
                <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-3 font-body text-body-sm text-error">
                  Não foi possível montar o link do WhatsApp. Entre em contato com a loja diretamente.
                </p>
              )}
            </>
          ) : (
            <>
              <p className="font-label text-label-md text-on-surface">
                {paymentCopy.label} — {paymentDescription}
              </p>
              {canPayNow && accessToken ? (
                <PayNowButton
                  accessToken={accessToken}
                  contactEmail={tenant.contact_email}
                  orderId={orderId}
                  storeSlug={tenant.slug}
                  whatsappPhone={tenant.whatsapp_phone}
                />
              ) : null}
            </>
          )}
        </div>

        <div className="mx-auto grid w-full max-w-2xl grid-cols-1 gap-6">
          {pixPayment ? (
            <PixPaymentPanel
              amount={pixPayment.amount}
              copyPasteCode={pixPayment.copyPasteCode}
              pixKey={pixPayment.pixKey}
              pixKeyType={pixPayment.pixKeyType}
              qrCodeSvg={pixPayment.qrCodeSvg}
              recipientName={pixPayment.recipientName}
            />
          ) : null}

          <OrderTimeline timeline={timeline} />

          <OrderSummary
            discountTotal={order.discountTotal}
            items={order.items.map((item) => ({
              name: item.productName,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              subtotal: item.subtotal,
              variantLabel: item.variantLabel,
              variantId: item.variantId,
            }))}
            shippingTotal={order.shippingTotal}
            subtotal={order.subtotal}
            total={order.total}
            {...recordedShippingDisplay(order, "buyer", formatPrice)}
          />

          <div className="rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6">
            <h2 className="mb-3 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
              <Icon name="local_shipping" size={24} className="text-[var(--store-primary-text)]" />
              {isPickupOrder ? "Retirada na loja" : "Endereço de entrega"}
            </h2>
            {order.shippingMethod ? (
              <p className="mb-2 font-body text-body-sm text-on-surface">
                Modalidade: <strong data-testid="order-shipping-modality">{recordedDeliveryLabel(order.shippingMethod, order.shippingZone)}</strong>
                {order.shippingEstimatedDays ? ` — ${upToBusinessDays(order.shippingEstimatedDays)}` : ""}
              </p>
            ) : null}
            {scheduleText ? (
              <p className="mb-2 font-body text-body-sm text-on-surface">
                Entrega agendada: <strong data-testid="order-delivery-schedule">{scheduleText}</strong>
              </p>
            ) : null}
            {isPickupOrder ? (
              storeAddress ? (
                <p className="font-body text-body-sm text-on-surface-variant">
                  Endereço de retirada: {storeAddress.street}, {storeAddress.number}
                  {storeAddress.complement ? ` — ${storeAddress.complement}` : ""}
                  <br />
                  {storeAddress.neighborhood} — {storeAddress.city}/{storeAddress.state}
                  <br />
                  CEP {storeAddress.zip.replace(/(\d{5})(\d{3})/, "$1-$2")}
                </p>
              ) : (
                <div className="flex flex-col gap-3" data-testid="pickup-without-address">
                  <p className="font-body text-body-sm text-on-surface-variant">Retire seu pedido diretamente na loja.</p>
                  {tenant.whatsapp_phone || tenant.contact_email || tenant.instagram_handle ? (
                    <>
                      <p className="font-body text-body-sm text-on-surface-variant">Fale com a loja para combinar o local e o horário:</p>
                      <StorefrontContact contactEmail={tenant.contact_email} instagramHandle={tenant.instagram_handle} whatsappPhone={tenant.whatsapp_phone} />
                    </>
                  ) : null}
                </div>
              )
            ) : order.shippingAddress ? (
              <p className="font-body text-body-sm text-on-surface-variant">
                {order.shippingAddress.street}, {order.shippingAddress.number}
                {order.shippingAddress.complement ? ` — ${order.shippingAddress.complement}` : ""}
                <br />
                {order.shippingAddress.neighborhood} — {order.shippingAddress.city}/{order.shippingAddress.state}
                <br />
                CEP {order.shippingAddress.zip.replace(/(\d{5})(\d{3})/, "$1-$2")}
              </p>
            ) : null}
          </div>

          <Link
            className="mx-auto rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface-variant transition-colors hover:border-[var(--store-primary)]/50 hover:text-on-surface"
            href={`/loja/${tenant.slug}`}
          >
            Voltar para a loja
          </Link>
        </div>
      </div>
    </StorefrontShell>
  );
}
