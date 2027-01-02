/** Mensagens em português para o que o banco recusa. O banco é a autoridade; aqui só se traduz. */
export function describeRouteError(message: string | undefined, code?: string): string {
  const m = message ?? "";
  if (code === "42501") return "Você não tem permissão para alterar pedidos desta loja.";
  if (code === "PGRST202" || code === "42883") return "Entregas do dia ainda não estão disponíveis nesta loja.";
  if (m.includes("feature disabled")) return "Entregas do dia não estão no plano desta loja.";
  if (m.includes("order not found")) return "Pedido não encontrado.";
  if (m.includes("not an own delivery order")) return "Este pedido não é de entrega própria.";
  if (m.includes("order cancelled")) return "Este pedido foi cancelado.";
  if (m.includes("order not ready to leave")) return "O pagamento deste pedido ainda não foi confirmado. Ele só sai depois de pago (ou combinado para pagar na entrega).";
  if (m.includes("already delivered")) return "Este pedido já foi entregue.";
  if (m.includes("not out for delivery")) return "Marque primeiro que o pedido saiu para entrega.";
  if (m.includes("payment not confirmed")) return "Este pedido é de pagamento na entrega: confirme o recebimento ao marcar como entregue.";
  return "Não foi possível atualizar a entrega. Tente novamente.";
}
