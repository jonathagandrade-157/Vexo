"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";

import { getCart } from "@/features/cart/data";
import { getOwnedCartForCheckout } from "@/features/cart/ownership";
import { resolveCheckoutAvailability } from "@/features/checkout/checkout-availability";
import { getStorePixSettings } from "@/features/checkout/pix-settings";
import { isPaymentGatewayConnected } from "@/features/payments/checkout";
import { isShippingRequired, verifyShippingPriceFresh } from "@/features/shipping/checkout";
import { withScheduleChoice } from "@/features/shipping/schedule-address";
import { verifyMelhorEnvioShippingFresh } from "@/features/shipping/melhor-envio-checkout";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { sendOrderConfirmationEmail } from "@/lib/email/send-order-confirmation";
import { checkCheckoutRateLimit } from "./rate-limit";
import { checkCouponRateLimit } from "@/features/coupons/check";
import { couponCodeFromForm, couponSubmitRefusal } from "@/features/coupons/coupon-rules";
import { createOwnedOrder, type CheckoutShippingSelection } from "./create-owned-order";
import { orderConfirmationPath } from "./order-access";
import { friendlyCheckoutError, isAddressComplete } from "./schema";
import { whatsappCheckoutSchema, type CheckoutWhatsappActionState, type WhatsappCheckoutInput } from "./whatsapp-schema";

function fieldErrorsFrom(
  parsed: ReturnType<typeof whatsappCheckoutSchema.safeParse>,
): CheckoutWhatsappActionState["fieldErrors"] {
  if (parsed.success) return undefined;
  const fieldErrors: CheckoutWhatsappActionState["fieldErrors"] = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path[0] as keyof WhatsappCheckoutInput;
    fieldErrors[key] ??= issue.message;
  }
  return fieldErrors;
}

/**
 * Fase D2-B (revisão final). Mesma estrutura de `features/checkout/
 * actions.ts::createOrderAction` — mesma resolução de tenant/carrinho/
 * frete, mesma RPC `create_order_from_cart` — só o que muda é o que é
 * passado a ela e o que acontece depois (nunca Mercado Pago).
 * `order_source`/`payment_channel` são SEMPRE fixados aqui como
 * constantes literais, nunca lidos de `formData` — o cliente não tem
 * como declarar seu próprio pedido "whatsapp"/"external" por nenhum
 * outro caminho.
 */
export async function createOrderForWhatsappAction(
  storeSlug: string,
  _prevState: CheckoutWhatsappActionState,
  formData: FormData,
): Promise<CheckoutWhatsappActionState> {
  const parsed = whatsappCheckoutSchema.safeParse({
    customerName: formData.get("customerName"),
    customerEmail: formData.get("customerEmail"),
    customerPhone: formData.get("customerPhone"),
    zip: formData.get("zip"),
    street: formData.get("street"),
    number: formData.get("number"),
    complement: formData.get("complement"),
    neighborhood: formData.get("neighborhood"),
    city: formData.get("city"),
    state: formData.get("state"),
    shippingMethodId: formData.get("shippingMethodId"),
    shippingPrice: formData.get("shippingPrice"),
    scheduledDate: formData.get("scheduledDate"),
    scheduledSlot: formData.get("scheduledSlot"),
    paymentPreference: formData.get("paymentPreference"),
    cashChangeFor: formData.get("cashChangeFor"),
  });
  if (!parsed.success) {
    return { status: "error", fieldErrors: fieldErrorsFrom(parsed), message: "Verifique os campos destacados." };
  }

  const resolution = await resolveStorefrontTenant(storeSlug);
  if (resolution.status !== "ready") {
    return { status: "error", message: "Esta loja não está disponível no momento." };
  }

  // D19.1.3.1 (H1) — mesmo limite/mesma justificativa de createOrderAction
  // (features/checkout/actions.ts) — mesmo caminho final (create_order_from_cart).
  const rateLimit = await checkCheckoutRateLimit(resolution.tenant.id);
  if (rateLimit.limited) {
    return { status: "error", message: rateLimit.message };
  }

  // Gate central — decidido só pelo estado real da loja no momento do
  // submit, nunca pelo caminho que o cliente escolheu na UI (que pode
  // estar desatualizada). D14.1: a mesma função pura da página de
  // checkout decide aqui de novo, com dado lido agora mesmo do banco
  // (nunca um parâmetro do cliente) — cobre tanto `whatsapp`/`both`
  // (sempre aceitos, comportamento preservado) quanto o fallback de uma
  // loja `vexo` sem gateway conectado (novo, D14.1) — uma loja `vexo`
  // COM gateway conectado continua rejeitando este caminho, exatamente
  // como antes.
  const gatewayConnected = await isPaymentGatewayConnected(resolution.tenant.id);
  const { whatsappAllowed } = resolveCheckoutAvailability(
    resolution.tenant.checkout_mode,
    gatewayConnected,
    resolution.tenant.whatsapp_phone,
  );
  if (!whatsappAllowed) {
    return { status: "error", message: "Esta loja não aceita pedidos pelo WhatsApp." };
  }

  const cartOwnership = await getOwnedCartForCheckout(storeSlug, resolution.tenant.id);
  if (!cartOwnership) {
    return { status: "error", message: "Seu carrinho está vazio. Volte para a loja e adicione produtos." };
  }
  if (cartOwnership.checkoutOrderId) {
    redirect(orderConfirmationPath(storeSlug, resolution.tenant.id, cartOwnership.checkoutOrderId));
  }

  const { customerName, customerEmail, customerPhone, shippingMethodId, shippingPrice, shippingProvider, paymentPreference, zip, scheduledDate, scheduledSlot } = parsed.data;

  // "Se pagamento != cash: qualquer valor de troco enviado pelo navegador
  // deve ser ignorado" — nunca só validado/descartado por erro, IGNORADO
  // por completo: nem chega a ser lido para nada além deste `if`.
  const cashChangeFor = paymentPreference === "cash" ? (parsed.data.cashChangeFor ?? null) : null;

  // PIX só pode ser escolhido se a loja realmente configurou uma chave —
  // nunca deixa o cliente escolher uma opção que não leva a lugar nenhum
  // (prompt §32: "não deixar o cliente perdido").
  if (paymentPreference === "pix") {
    const pixSettings = await getStorePixSettings(resolution.tenant.id);
    if (!pixSettings) {
      return { status: "error", message: "Esta loja ainda não configurou uma chave Pix. Escolha outra forma de pagamento." };
    }
  }

  // Mesma regra de segurança de createOrderAction (Etapa 12): frete
  // obrigatório continua obrigatório também no caminho WhatsApp — o canal
  // de pagamento muda, a exigência de entrega não. D3.1: também resolve a
  // modalidade real (nunca a que o cliente enviou) — só ela decide se o
  // endereço de entrega é obrigatório.
  let isPickup = false;
  let shippingType: string | null = null;
  let melhorEnvioShipping: { serviceId: string; name: string; price: number; estimatedDays: number | null } | null = null;

  if (shippingProvider === "melhor_envio") {
    // D3.2-B Ponto 2E: mesma regra de createOrderAction — nunca pickup,
    // nunca fallback silencioso para flat_rate, sempre recotação nova.
    if (shippingMethodId === undefined || shippingPrice === undefined || !zip) {
      return { status: "error", message: "Selecione uma opção de entrega antes de finalizar o pedido." };
    }
    const fresh = await verifyMelhorEnvioShippingFresh(resolution.tenant.id, cartOwnership.id, zip, shippingMethodId, shippingPrice);
    if (!fresh.valid) {
      return {
        status: "error",
        message: "O valor do frete mudou ou não está mais disponível. Atualize a página e selecione a opção de entrega novamente.",
      };
    }
    melhorEnvioShipping = fresh;
  } else if (shippingMethodId === undefined || shippingPrice === undefined) {
    if (await isShippingRequired(resolution.tenant.id)) {
      return { status: "error", message: "Selecione uma opção de entrega antes de finalizar o pedido." };
    }
  } else {
    const fresh = await verifyShippingPriceFresh(resolution.tenant.id, shippingMethodId, shippingPrice, { zip, subtotal: (await getCart(storeSlug)).subtotal });
    if (!fresh.valid) {
      return {
        status: "error",
        message: "O valor do frete mudou. Atualize a página e selecione a opção de entrega novamente.",
      };
    }
    isPickup = fresh.type === "pickup";
    shippingType = fresh.type;
  }

  // D3.1 §7/§2: mesma regra de createOrderAction — retirada na loja não
  // tem endereço de entrega do cliente, descartado por completo; as
  // demais modalidades continuam exigindo o endereço.
  let shippingAddress: Record<string, string | null> | null = null;
  if (!isPickup) {
    if (!isAddressComplete(parsed.data)) {
      return { status: "error", message: "Informe o endereço de entrega completo." };
    }
    const { street, number, complement, neighborhood, city, state } = parsed.data;
    shippingAddress = withScheduleChoice(
      { zip: zip as string, street, number, complement: complement ?? null, neighborhood, city, state },
      shippingType,
      { scheduledDate, scheduledSlot },
    );
  }

  // Segurança do troco (prompt §11): o total usado na validação é sempre
  // o total REAL calculado pelo servidor — `cart.subtotal` vem de
  // features/cart/data.ts (join ao vivo com products, nunca um valor do
  // navegador) e `shippingPrice` já foi revalidado fresco acima contra
  // `shipping_methods.price`. Rejeitado ANTES de criar o pedido — nunca
  // um pedido "órfão" com troco insuficiente.
  if (cashChangeFor !== null) {
    const cart = await getCart(storeSlug);
    // D3.2-B Ponto 2E: quando a modalidade é melhor_envio, o preço
    // confiável é sempre o já revalidado (`melhorEnvioShipping.price`),
    // nunca `shippingPrice` bruto do cliente — usá-lo aqui permitiria
    // subestimar o total esperado e passar na checagem de troco com um
    // valor insuficiente.
    const expectedTotal = cart.subtotal + (melhorEnvioShipping?.price ?? shippingPrice ?? 0);
    if (cashChangeFor < expectedTotal) {
      return { status: "error", fieldErrors: { cashChangeFor: "O valor informado é menor que o total do pedido." }, message: "Verifique os campos destacados." };
    }
  }

  const shipping: CheckoutShippingSelection = melhorEnvioShipping
    ? { kind: "melhor_envio", ...melhorEnvioShipping }
    : shippingMethodId !== undefined && shippingPrice !== undefined
      ? { kind: "method", methodId: shippingMethodId, expectedPrice: shippingPrice }
      : { kind: "none" };

  // Mesmo limite de tentativas de cupom do checkout online (ver actions.ts).
  const couponCode = couponCodeFromForm(formData);
  if (couponCode) {
    const couponLimit = await checkCouponRateLimit(resolution.tenant.id, cartOwnership.id);
    if (couponLimit.limited) return { status: "error", message: couponLimit.message };
  }

  const checkout = await createOwnedOrder({
    tenantId: resolution.tenant.id,
    cartId: cartOwnership.id,
    ownerTokenHash: cartOwnership.ownerTokenHash,
    customerName,
    customerEmail,
    customerPhone,
    shippingAddress,
    orderSource: "whatsapp",
    paymentChannel: "external",
    requestedPaymentMethod: paymentPreference,
    cashChangeFor,
    shipping,
    couponCode,
  });

  if (!checkout.ok) {
    // Cupom recusado no envio (esgotou, venceu...): relê o checkout para o
    // resumo perder o desconto e o próximo envio ir sem o cupom.
    if (couponSubmitRefusal(checkout.error)?.refreshPreview) revalidatePath(`/loja/${storeSlug}/checkout`);
    return { status: "error", message: friendlyCheckoutError(checkout.error) };
  }
  const { orderId } = checkout;

  revalidatePath(`/loja/${storeSlug}`);
  revalidatePath(`/loja/${storeSlug}/carrinho`);

  // JON-13 — mesmo princípio de createOrderAction (features/checkout/
  // actions.ts): e-mail de "recebemos seu pedido" via after() (nunca
  // atrasa o redirect abaixo), nunca "confirmado" — o pagamento deste
  // fluxo é sempre combinado fora da VEXO (WhatsApp/PIX direto).
  if (checkout.created) {
    after(() =>
      sendOrderConfirmationEmail({
        tenantId: resolution.tenant.id,
        orderId,
        customerEmail,
        storeName: resolution.tenant.name,
        storeSlug,
      }),
    );
  }

  // Nunca cria payment/gateway aqui: create_payment_for_order/
  // initiatePaymentForOrder simplesmente não são chamadas — o pedido já
  // nasce completo com payment_channel='external'/payment_status='EXTERNAL'
  // (decidido dentro da própria RPC). O link do WhatsApp é montado na
  // página de confirmação (features/checkout/whatsapp-link.ts), nunca
  // aqui, para nunca passar telefone/mensagem/total por querystring.
  redirect(orderConfirmationPath(storeSlug, resolution.tenant.id, orderId));
}
