import { z } from "zod";

/**
 * Estoque dos canais: rótulos, validação e tradução de erros. Fica fora de
 * stock-actions.ts porque arquivos "use server" só exportam funções.
 */

export const CHANNEL_STOCK_STATUSES = ["none", "pending", "applied", "review", "reversed", "error"] as const;
export type ChannelStockStatus = (typeof CHANNEL_STOCK_STATUSES)[number];

export const CHANNEL_STOCK_STATUS_LABELS: Record<ChannelStockStatus, string> = {
  none: "Sem movimento",
  pending: "Precisa de ação",
  applied: "Estoque baixado",
  review: "Em revisão",
  reversed: "Estornado",
  error: "Erro — reprocessar",
};

export const CHANNEL_LINE_STATUS_LABELS: Record<string, string> = {
  waiting: "Sem movimento",
  pending: "Precisa de ação",
  applied: "Estoque baixado",
  reversed: "Estornado",
};

/** Motivo gravado pelo banco → explicação ao lojista. */
export const CHANNEL_STOCK_REASON_LABELS: Record<string, string> = {
  sync_disabled: "A atualização de estoque deste canal está desativada.",
  historical: "Venda confirmada antes da ativação da atualização de estoque: não movimenta o saldo.",
  paused_period: "Venda confirmada enquanto a atualização estava pausada: não movimenta o saldo.",
  paused: "Atualização de estoque pausada. A baixa acontece ao reativar e reprocessar.",
  awaiting_payment: "Aguardando o pagamento no canal.",
  not_paid: "Pedido sem pagamento confirmado no canal.",
  no_link: "Item sem vínculo com o catálogo. Confirme a variação correspondente.",
  link_invalid: "O vínculo aponta para um produto ou variação que não está mais disponível. Escolha outro.",
  insufficient_stock: "Saldo insuficiente na Only Seller. Ajuste o estoque e reprocesse.",
  missing_closed_at: "O canal não informou a data de confirmação da venda. Revise antes de mexer no estoque.",
  missing_listing_id: "Um item veio sem o identificador do anúncio. Revise o pedido no canal.",
  cancelled_without_movement: "Cancelado antes de qualquer baixa: nada a devolver.",
  cancelled_before_shipment: "Cancelado antes do envio: o saldo foi devolvido uma vez.",
  cancelled_after_shipment: "Cancelado depois do envio, sem confirmação de que a mercadoria voltou. Confirme o retorno físico.",
  cancelled_shipment_unknown: "Cancelado sem informação de envio. Confirme se a mercadoria está disponível.",
  cancelled_while_paused: "Cancelamento recebido com a atualização pausada para uma venda que já tinha baixado. Concilie.",
  pending_cancel: "Cancelamento em andamento no canal. Aguarde ou decida após confirmar.",
  invalid: "O canal invalidou o pedido. Revise antes de devolver ao estoque.",
  partially_refunded: "Reembolso parcial no canal. Revise as quantidades.",
  paid_regressed: "O pedido deixou de constar como pago no canal (ex.: venda não concretizada).",
  quantity_changed: "O canal mudou a quantidade ou removeu um item depois da baixa. A baixa original foi mantida.",
  paid_after_reversal: "O canal voltou a informar o pedido como pago depois do estorno.",
  IN_CANCEL: "Cancelamento em análise na Shopee. Aguarde ou decida após confirmar.",
  TO_RETURN: "Devolução aberta pelo comprador na Shopee. Decida quando a mercadoria voltar.",
  cancel_requested: "O comprador pediu o cancelamento no TikTok Shop. Aguarde a decisão no canal ou decida após confirmar.",
  return_requested: "Houve devolução na Shopee. Confirme se a mercadoria voltou antes de devolver ao estoque.",
  review_kept: "Revisão concluída: a baixa foi mantida.",
  reversed: "Baixa estornada.",
};

export function describeChannelStockReason(reason: string | null | undefined): string | null {
  if (!reason) return null;
  if (reason.startsWith("db_")) return "Falha inesperada ao processar o estoque. Use \"Reprocessar\".";
  return CHANNEL_STOCK_REASON_LABELS[reason] ?? reason;
}

export const CHANNEL_STOCK_EVENT_LABELS: Record<string, string> = {
  paid_after_cancel_ignored: "Status \"pago\" recebido depois do cancelamento: ignorado.",
  cancelled_while_paused: "Cancelamento recebido durante a pausa da atualização de estoque.",
  quantity_changed: "Quantidade alterada ou item removido depois da baixa.",
  return_requested: "Devolução aberta pelo comprador no canal.",
};

export function describeChannelStockEvent(kind: string): string {
  if (kind.startsWith("review_resolved:")) return "Revisão resolvida pelo lojista.";
  return CHANNEL_STOCK_EVENT_LABELS[kind] ?? kind;
}

export const MOVEMENT_REASON_LABELS: Record<string, string> = {
  paid_order: "Baixa da venda paga",
  cancelled_before_shipment: "Estorno: cancelado antes do envio",
  manual_restock: "Estorno: devolução confirmada pelo lojista",
};

const uuid = z.string().uuid();

export const confirmLinkSchema = z.object({
  lineId: uuid,
  productId: uuid,
  variantId: uuid.nullable(),
});

export const orderIdSchema = z.object({ orderId: uuid });

export const resolveReviewSchema = z.object({
  orderId: uuid,
  decision: z.enum(["restock", "keep"]),
});

export const stockSyncSchema = z.object({
  connectionId: uuid,
  enabled: z.boolean(),
});

export const linkSearchSchema = z.object({ query: z.string().trim().min(2).max(100) });

export interface LinkCatalogItem {
  productId: string;
  variantId: string | null;
  productName: string;
  variantLabel: string | null;
  sku: string | null;
  barcode: string | null;
  stockQuantity: number | null;
  exactMatch: boolean;
}

export type ChannelStockActionResult<T = undefined> =
  | { ok: true; data: T; message?: string }
  | { ok: false; error: string };

const DB_ERRORS: [RegExp, string][] = [
  [/insufficient permission/i, "Você não tem permissão para esta ação."],
  [/store is not available/i, "Loja indisponível."],
  [/requires selecting a variant/i, "Este produto tem variações: escolha a variação vendida."],
  [/selected option is not available/i, "A variação escolhida não pertence a este produto."],
  [/product is not available/i, "Produto não encontrado nesta loja."],
  [/order line not found|order not found|connection not found/i, "Registro não encontrado nesta loja."],
  [/no stock review to resolve/i, "Este pedido não tem revisão pendente."],
  [/listing not found/i, "Anúncio não encontrado nesta loja."],
  [/paid order cannot be restocked/i, "Um pedido pago no canal não pode voltar ao estoque."],
  [/must be connected/i, "Reconecte a conta antes de ativar a atualização de estoque."],
];

export function describeChannelStockError(message: string | null | undefined): string {
  for (const [pattern, text] of DB_ERRORS) if (message && pattern.test(message)) return text;
  return "Não foi possível concluir. Tente novamente.";
}

/**
 * Espelho de private.sales_channel_order_stock_state (migration do TikTok Shop):
 * estado do pedido no canal para a regra de estoque.
 */
export function channelOrderStockState(channel: string, status: string, detail: string | null = null): "paid" | "cancelled" | "review" | "unpaid" {
  if (channel === "mercadolivre") {
    if (status === "paid") return "paid";
    if (status === "cancelled") return "cancelled";
    if (["pending_cancel", "invalid", "partially_refunded"].includes(status)) return "review";
    return "unpaid";
  }
  if (channel === "shopee") {
    if (["READY_TO_SHIP", "PROCESSED", "RETRY_SHIP", "SHIPPED", "TO_CONFIRM_RECEIVE", "COMPLETED", "INVOICE_PENDING"].includes(status)) return "paid";
    if (status === "CANCELLED") return "cancelled";
    if (["IN_CANCEL", "TO_RETURN"].includes(status)) return "review";
    return "unpaid";
  }
  if (channel === "tiktokshop") {
    if (status === "CANCELLED") return "cancelled";
    if (["ON_HOLD", "AWAITING_SHIPMENT", "PARTIALLY_SHIPPING", "AWAITING_COLLECTION", "IN_TRANSIT", "DELIVERED", "COMPLETED"].includes(status)) {
      return detail === "cancel_requested" ? "review" : "paid";
    }
    return "unpaid";
  }
  return "unpaid";
}

/** Devolver ao estoque pela revisão: pedido fora de "pago", ou revisão de devolução (Shopee). */
export function canRestockFromReview(order: {
  channel: string;
  externalStatus: string;
  externalStatusDetail?: string | null;
  stockReviewReason: string | null;
}): boolean {
  return (
    channelOrderStockState(order.channel, order.externalStatus, order.externalStatusDetail ?? null) !== "paid" ||
    order.stockReviewReason === "return_requested"
  );
}

export const linkListingSchema = z.object({
  listingId: uuid,
  productId: uuid,
  variantId: uuid.nullable(),
});

/** Status do envio: Mercado Livre (GET /shipments/{id}) e Shopee (LogisticsStatus do pacote). */
export const SHIPMENT_STATUS_LABELS: Record<string, string> = {
  LOGISTICS_NOT_START: "Envio não iniciado",
  LOGISTICS_PENDING_ARRANGE: "Aguardando programação do envio",
  LOGISTICS_READY: "Pronto para programar o envio",
  LOGISTICS_REQUEST_CREATED: "Envio programado",
  LOGISTICS_PICKUP_DONE: "Coletado pela transportadora",
  LOGISTICS_PICKUP_RETRY: "Nova tentativa de coleta",
  LOGISTICS_PICKUP_FAILED: "Falha na coleta ou na entrega",
  LOGISTICS_DELIVERY_DONE: "Entregue",
  LOGISTICS_DELIVERY_FAILED: "Falha na entrega",
  LOGISTICS_INVALID: "Envio cancelado antes da programação",
  LOGISTICS_REQUEST_CANCELED: "Envio programado e cancelado",
  LOGISTICS_COD_REJECTED: "Pagamento na entrega recusado",
  LOGISTICS_LOST: "Extraviado pela transportadora",
  pending: "Pendente",
  handling: "Em preparação",
  ready_to_ship: "Pronto para envio",
  shipped: "Enviado",
  delivered: "Entregue",
  not_delivered: "Não entregue",
  not_verified: "Não verificado",
  cancelled: "Envio cancelado",
  // TikTok Shop (package_status dos itens do pedido).
  TO_FULFILL: "Aguardando o vendedor programar o envio",
  PROCESSING: "Envio programado, aguardando coleta",
  FULFILLING: "Coletado, em trânsito",
  COMPLETED: "Entregue",
  CANCELLED: "Pacote cancelado",
};

/**
 * Por que o envio de estoque de um anúncio não foi confirmado, na língua do
 * lojista (códigos gravados pela fila de publicação, JON-178). Resposta
 * perdida e falhas temporárias voltam sozinhas; as recusas pedem ação.
 */
const PUBLISH_ERROR_HINTS: Record<string, string> = {
  zero_not_supported: "O TikTok Shop não aceita estoque zero pela API. Ajuste este anúncio direto no painel do TikTok Shop até repor; quando houver estoque, a Only Seller envia o saldo de novo.",
  fulfillment_managed: "Anúncio no estoque do marketplace (Full): o saldo é controlado pelo canal.",
  sku_required: "O anúncio precisa de SKU vinculado para receber o estoque.",
  variation_required: "Vincule a variação certa do anúncio para enviar o estoque.",
  variation_not_found: "A variação não existe mais no anúncio. Refaça o vínculo.",
  item_rejected: "O canal recusou a atualização deste anúncio. Confira o anúncio no canal.",
  model_rejected: "O canal recusou a atualização desta variação. Confira o anúncio no canal.",
  unexpected_error: "O canal não confirmou o envio (resposta perdida). Vamos reenviar o mesmo saldo; nada é somado em dobro.",
  timeout: "O canal não respondeu a tempo. Vamos reenviar o mesmo saldo; nada é somado em dobro.",
  network_error: "A conexão com o canal caiu. Vamos reenviar o mesmo saldo; nada é somado em dobro.",
  server_error: "O canal está instável. Nova tentativa agendada.",
  rate_limited: "O canal pediu para esperar. Nova tentativa agendada.",
  time_budget_exceeded: "Fila longa: este anúncio fica para a próxima rodada.",
  not_connected: "A conexão com o canal não está ativa. Reconecte para retomar os envios.",
  needs_reconnection: "A autorização do canal expirou. Reconecte para retomar os envios.",
  unauthorized: "A autorização do canal expirou. Vamos tentar renovar; se continuar, reconecte.",
  forbidden: "O canal não permite esta atualização para a sua conta. Confira as permissões no canal.",
};

export function describePublishError(code: string | null | undefined): string | null {
  if (!code) return null;
  return PUBLISH_ERROR_HINTS[code] ?? "O canal recusou o envio. Confira o anúncio no canal.";
}
