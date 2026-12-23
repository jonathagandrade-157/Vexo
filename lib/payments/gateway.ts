import "server-only";

/**
 * Abstração de gateway de pagamento (arquitetura Etapa 11 §2) — checkout
 * e webhook falam só com esta interface, nunca com um provedor
 * específico diretamente. Só Mercado Pago é implementado nesta etapa
 * (`mercadopago.ts`); PagBank/Asaas/Stripe entram depois só adicionando
 * um novo arquivo + um `case` em `registry.ts`, sem tocar checkout ou
 * webhook.
 */

export type PaymentProvider = "mercadopago";

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string | null;
  /** Identificador da conta conectada no provedor (ex.: `user_id` do Mercado Pago) — nunca um segredo. */
  providerAccountId: string;
  liveMode: boolean | null;
  expiresAt: Date | null;
}

export interface CreatePaymentInput {
  accessToken: string;
  orderId: string;
  orderNumber: string;
  /** Chave estável por pedido para retries não criarem outra cobrança/preference. */
  idempotencyKey: string;
  /** Sempre `orders.total` já calculado pelo servidor (Etapa 10) — o gateway nunca recebe um valor vindo do cliente. */
  amount: number;
  customerEmail: string;
  /** URL para onde o provedor redireciona o cliente de volta (a confirmação do pedido, Etapa 10). */
  backUrl: string;
  /** URL do endpoint de webhook desta etapa. */
  notificationUrl: string;
}

export interface CreatePaymentResult {
  /** Identificador do que foi criado no gateway (ex.: preference id do Mercado Pago) — não é necessariamente o id do pagamento final, que só existe depois que o cliente paga. */
  externalId: string;
  /** URL para onde redirecionar o cliente para efetivamente pagar. */
  checkoutUrl: string;
}

export type NormalizedPaymentStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "REFUNDED";

export interface PaymentDetails {
  externalId: string;
  status: NormalizedPaymentStatus;
  amount: number;
  method: string | null;
  /** O que o checkout gravou como `external_reference` ao criar o pagamento — sempre o `order_id` (arquitetura §12.1: nunca um tenant_id solto do payload). */
  externalReference: string | null;
  currency: string | null;
  /** `collector_id` do pagamento consultado no provedor. */
  providerAccountId: string | null;
}

export interface WebhookEvent {
  /** Chave de idempotência (arquitetura §12.1: `(provider, event_id)` único). */
  eventId: string;
  /** Identificador da conta do lojista no provedor — usado para resolver o tenant via `store_payment_providers`, nunca um tenant_id do payload. */
  providerAccountId: string | null;
  /** Id do pagamento no provedor, a ser consultado via `getPayment` para obter o estado real (nunca confiar só no payload do webhook). */
  paymentExternalId: string | null;
}

/**
 * JON-222 — o gateway recusou a criação porque a chave de idempotência já foi
 * usada (Mercado Pago responde 409 em APIs que documentam esse caso). Nunca
 * trocar a chave para contornar: uma chave nova pode gerar cobrança em dobro.
 */
export class PaymentConflictError extends Error {
  constructor() {
    super("payment gateway: idempotency key already used (409)");
    this.name = "PaymentConflictError";
  }
}

export interface PaymentGateway {
  readonly provider: PaymentProvider;
  getAuthorizeUrl(state: string, redirectUri: string, codeChallenge?: string): string;
  exchangeCodeForTokens(code: string, redirectUri: string, codeVerifier?: string): Promise<OAuthTokens>;
  createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult>;
  getPayment(accessToken: string, externalId: string): Promise<PaymentDetails>;
  /**
   * JON-222 — link de pagamento de uma cobrança já criada (preference do
   * Mercado Pago), para o cliente pagar um pedido pendente sem criar outra.
   * `null` quando a cobrança não existe ou não pertence a este pedido.
   */
  getCheckoutUrl(accessToken: string, externalId: string, expectedReference: string): Promise<string | null>;
  /**
   * JON-222 — status de TODAS as tentativas de pagamento do pedido
   * (`external_reference`), para não abrir uma segunda tentativa enquanto um
   * Pix ou boleto já emitido ainda está em processamento.
   */
  listPaymentStatuses(accessToken: string, externalReference: string): Promise<NormalizedPaymentStatus[]>;
  /**
   * JON-15 — busca um pagamento pelo `external_reference` (sempre
   * `order_id`, arquitetura §12.1), não pelo id do pagamento em si.
   * Existe separada de `getPayment` porque, antes de QUALQUER webhook
   * chegar, `payments.external_id` só guarda o preference_id da
   * criação do checkout (`createPayment`) — nunca o id real do
   * pagamento, que só o próprio Mercado Pago sabe até notificar.
   * `getPayment` exige o id real; esta função existe exatamente para o
   * caso em que ele ainda é desconhecido (reconciliação de webhook
   * perdido). Devolve `null` quando nenhum pagamento foi encontrado
   * pra esse pedido ainda.
   */
  searchPaymentByExternalReference(accessToken: string, externalReference: string): Promise<PaymentDetails | null>;
  verifyWebhookSignature(headers: Headers, rawBody: string, notificationDataId?: string | null): boolean;
  parseWebhookEvent(headers: Headers, payload: unknown): WebhookEvent | null;
  refundPayment(accessToken: string, externalId: string): Promise<void>;
}
