/** Expedição (JON-191): rótulos e mensagens. */

export const PACKAGE_STATUS_LABELS: Record<string, string> = {
  picking: "Em separação",
  packed: "Conferido, aguardando despacho",
  shipped: "Despachado",
  ready_for_pickup: "Pronto para retirada",
  delivered: "Entregue",
  cancelled: "Cancelado",
};
export const METHOD_LABELS: Record<string, string> = { shipping: "Envio", pickup: "Retirada na loja" };
export const FULFILLMENT_STATUS_LABELS: Record<string, string> = {
  open: "A separar",
  partial: "Entrega parcial",
  completed: "Concluída",
  cancelled: "Cancelada",
};
export const EVENT_LABELS: Record<string, string> = {
  opened: "Expedição aberta",
  package_created: "Volume criado",
  scan_ok: "Leitura conferida",
  scan_error: "Leitura recusada",
  item_removed: "Item retirado do volume",
  packed: "Volume conferido",
  label: "Etiqueta gerada",
  shipped: "Despachado",
  ready_for_pickup: "Pronto para retirada",
  picked_up: "Retirado pelo cliente",
  delivered: "Entregue",
  cancelled: "Cancelado",
};
export const ORDER_HISTORY_LABELS: Record<string, string> = {
  FULFILLMENT_OPENED: "Expedição iniciada",
  FULFILLMENT_PACKED: "Volume conferido",
  FULFILLMENT_SHIPPED: "Volume despachado",
  FULFILLMENT_READY_FOR_PICKUP: "Volume pronto para retirada",
  FULFILLMENT_PICKED_UP: "Volume retirado na loja",
  FULFILLMENT_DELIVERED: "Volume entregue",
};

export function describeScan(result: { status_code: string; reason?: string; label?: string; allocated?: number; quantity?: number; code?: string }): { ok: boolean; text: string } {
  if (result.status_code === "duplicate") return { ok: true, text: "Leitura já registrada (nada foi somado de novo)." };
  if (result.status_code === "applied") return { ok: true, text: `${result.label}: ${result.allocated} de ${result.quantity}` };
  switch (result.reason) {
    case "not_in_order":
      return { ok: false, text: `Código ${result.code} não pertence a este pedido. Confira o produto.` };
    case "already_complete":
      return { ok: false, text: `${result.label}: todas as ${result.quantity} unidades já foram separadas.` };
    case "package_closed":
      return { ok: false, text: "Este volume já foi fechado." };
    case "wrong_pickup_code":
      return { ok: false, text: "Código de retirada não confere." };
    default:
      return { ok: false, text: "Leitura recusada." };
  }
}

export function describeFulfillmentError(message: string | undefined): string {
  const m = message ?? "";
  if (m.includes("order has packages that already left")) return "Há volumes que já saíram da loja: o pedido não pode ser cancelado.";
  if (m.includes("order is not ready for fulfillment")) return "O pedido ainda não está pago ou já foi concluído.";
  if (m.includes("order has no items")) return "O pedido não tem itens para separar.";
  if (m.includes("pickup is only available")) return "Retirada na loja só vale para pedidos do site.";
  if (m.includes("fulfillment is closed")) return "A expedição deste pedido já terminou.";
  if (m.includes("package is empty")) return "Leia ao menos um item antes de fechar o volume.";
  if (m.includes("package is already closed")) return "Este volume já foi fechado.";
  if (m.includes("label needs")) return "Feche (confira) o volume de envio antes da etiqueta.";
  if (m.includes("invalid carrier or tracking")) return "Informe a transportadora e um código de rastreio válido (4 a 40 letras, números ou hífen).";
  if (m.includes("shipping needs")) return "Gere a etiqueta com o rastreio antes de despachar.";
  if (m.includes("not ready for pickup")) return "Este volume não está pronto para retirada.";
  if (m.includes("inform who picked up")) return "Informe quem retirou.";
  if (m.includes("only shipped packages")) return "Só volumes despachados podem ser marcados como entregues.";
  if (m.includes("insufficient permission")) return "Você não tem permissão para esta ação.";
  return "Não foi possível concluir. Tente de novo.";
}
