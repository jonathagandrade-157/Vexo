/**
 * Tipos compartilhados dos canais de venda (marketplaces). Nada aqui é
 * específico de um marketplace: cada canal converte o próprio formato
 * para `NormalizedChannelOrder` no seu `mapper.ts`.
 */

export const SALES_CHANNELS = ["mercadolivre", "shopee", "tiktokshop"] as const;
export type SalesChannel = (typeof SALES_CHANNELS)[number];

export const VEXO_ORDER_STATUSES = ["PENDING", "PAID", "PREPARING", "SHIPPED", "DELIVERED", "CANCELLED"] as const;
export type VexoOrderStatus = (typeof VEXO_ORDER_STATUSES)[number];

export type ConnectionStatus = "connected" | "needs_reconnection" | "disconnected";
export type ConnectionSyncStatus = "never" | "running" | "succeeded" | "failed" | "partial";

export interface NormalizedChannelOrderItem {
  externalItemId: string | null;
  externalVariationId: string | null;
  sellerSku: string | null;
  title: string;
  variationLabel: string | null;
  quantity: number;
  unitPrice: number | null;
  currency: string | null;
}

export interface NormalizedChannelOrder {
  externalOrderId: string;
  externalPackId: string | null;
  /** Status original do marketplace, sem tradução. */
  externalStatus: string;
  externalStatusDetail: string | null;
  /** Status do VEXO quando há correspondência; null quando não há. */
  vexoStatus: VexoOrderStatus | null;
  currency: string | null;
  totalAmount: number | null;
  paidAmount: number | null;
  /** ISO 8601. */
  orderedAt: string;
  /** ISO 8601 da última alteração no marketplace, quando informada. */
  externalUpdatedAt: string | null;
  /**
   * ISO 8601 da confirmação do pedido no canal (Mercado Livre:
   * `date_closed`). Define a elegibilidade para baixa de estoque.
   */
  closedAt?: string | null;
  /** ID do envio no canal, quando houver. */
  shippingId?: string | null;
  /**
   * Situação do envio, só quando consultada nesta importação. `undefined`
   * ou `null` = não consultado (o valor já gravado é mantido).
   */
  shipment?: ChannelShipmentInfo | null;
  items: NormalizedChannelOrderItem[];
}

export interface ChannelShipmentInfo {
  /** Status original do envio (Mercado Livre: pending, handling, ready_to_ship, shipped, delivered, ...). */
  status: string | null;
  /** ISO 8601 de quando o envio saiu, se saiu. */
  shippedAt: string | null;
}

/** Payload aceito por `public.sales_channel_upsert_order` (snake_case, sem loja/canal/conta). */
export function toUpsertPayload(order: NormalizedChannelOrder): Record<string, unknown> {
  return {
    external_order_id: order.externalOrderId,
    external_pack_id: order.externalPackId,
    external_status: order.externalStatus,
    external_status_detail: order.externalStatusDetail,
    vexo_status: order.vexoStatus,
    currency: order.currency,
    total_amount: order.totalAmount,
    paid_amount: order.paidAmount,
    ordered_at: order.orderedAt,
    external_updated_at: order.externalUpdatedAt,
    external_closed_at: order.closedAt ?? null,
    shipping_id: order.shippingId ?? null,
    shipment_known: Boolean(order.shipment),
    shipment_status: order.shipment?.status ?? null,
    shipment_shipped_at: order.shipment?.shippedAt ?? null,
    items: order.items.map((item) => ({
      external_item_id: item.externalItemId,
      external_variation_id: item.externalVariationId,
      seller_sku: item.sellerSku,
      title: item.title,
      variation_label: item.variationLabel,
      quantity: item.quantity,
      unit_price: item.unitPrice,
      currency: item.currency,
    })),
  };
}

export interface ChannelTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  refreshExpiresAt: Date | null;
}

export type ChannelApiErrorCode =
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "RATE_LIMITED"
  | "SERVER_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "BAD_REQUEST"
  | "INVALID_RESPONSE"
  /** Autorização do lojista inválida, expirada ou revogada: exige reconectar. */
  | "INVALID_GRANT"
  /** Credencial do aplicativo VEXO inválida: problema de configuração, nunca do lojista. */
  | "INVALID_CLIENT"
  /** Aplicativo bloqueado no marketplace: problema da VEXO, nunca do lojista. */
  | "APP_BLOCKED"
  /** O lojista entrou com um usuário colaborador em vez do administrador da conta. */
  | "OPERATOR_USER"
  | "UNKNOWN";

/**
 * Erro classificado de chamada a um marketplace. A mensagem nunca contém
 * token, segredo ou dado pessoal: só canal, operação e status HTTP.
 */
export class ChannelApiError extends Error {
  readonly channel: SalesChannel;
  readonly status: number | null;
  readonly code: ChannelApiErrorCode;
  readonly retryable: boolean;

  constructor(params: { channel: SalesChannel; status: number | null; code: ChannelApiErrorCode; message: string; retryable?: boolean }) {
    super(params.message);
    this.name = "ChannelApiError";
    this.channel = params.channel;
    this.status = params.status;
    this.code = params.code;
    this.retryable = params.retryable ?? (params.code === "RATE_LIMITED" || params.code === "SERVER_ERROR" || params.code === "TIMEOUT" || params.code === "NETWORK_ERROR");
  }
}

/** Código curto e seguro para gravar em `last_sync_error_code` e mostrar na interface. */
export function errorCodeOf(err: unknown): string {
  if (err instanceof ChannelApiError) return err.code.toLowerCase();
  if (err instanceof Error && /^[a-z_]{3,64}$/.test(err.message)) return err.message;
  return "unknown";
}
