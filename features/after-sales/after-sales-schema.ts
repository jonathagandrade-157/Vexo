/**
 * Pós-venda (JON-188): rótulos, cálculo da diferença para a prévia e
 * mensagens. O banco recalcula tudo e é a autoridade.
 */

export type AfterSalesResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

export const CASE_KIND_LABELS = { exchange: "Troca", return: "Devolução" } as const;
export const CASE_STATUS_LABELS: Record<string, string> = { open: "Em andamento", resolved: "Concluído", cancelled: "Cancelado" };
export const SETTLEMENT_LABELS: Record<string, string> = { pending: "Pendente", settled: "Acertado", not_needed: "Sem diferença" };
export const METHOD_LABELS: Record<string, string> = { cash: "Dinheiro", pix: "Pix", card: "Cartão", store_credit: "Vale" };

export const EVENT_LABELS: Record<string, string> = {
  opened: "Atendimento aberto",
  settled: "Financeiro acertado",
  received: "Peças recebidas",
  inspected: "Peças inspecionadas",
};

/** Diferença em centavos: > 0 o cliente paga; < 0 a loja devolve ou dá vale. */
export function differenceCents(returned: Array<{ unitPriceCents: number; quantity: number }>, taken: Array<{ unitPriceCents: number; quantity: number }>) {
  const sum = (lines: Array<{ unitPriceCents: number; quantity: number }>) => lines.reduce((s, l) => s + l.unitPriceCents * l.quantity, 0);
  return sum(taken) - sum(returned);
}

export function describeDifference(cents: number, format: (c: number) => string): string {
  if (cents > 0) return `Cliente paga ${format(cents)}`;
  if (cents < 0) return `Loja devolve ${format(-cents)} (reembolso ou vale)`;
  return "Sem diferença de valor";
}

export function newOperationKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function describeAfterSalesError(message: string | undefined): string {
  const m = message ?? "";
  if (m.includes("insufficient permission to refund")) return "Só gerente, administrador ou dono devolve dinheiro. Ofereça vale ou chame um responsável.";
  if (m.includes("insufficient permission")) return "Você não tem permissão para esta ação.";
  if (m.includes("quantity above what can still be returned")) return "Quantidade acima do que ainda pode voltar desta venda.";
  if (m.includes("quantity above what is still expected")) return "Quantidade acima do que falta receber.";
  if (m.includes("inspect only items already received")) return "Só dá para inspecionar peças já recebidas.";
  if (m.includes("describe the damage")) return "Descreva a avaria.";
  if (m.includes("case already settled")) return "O financeiro deste atendimento já foi acertado.";
  if (m.includes("case is not open")) return "Este atendimento já foi concluído.";
  if (m.includes("open the cash register")) return "Abra o caixa para movimentar dinheiro.";
  if (m.includes("not enough cash")) return "Não há dinheiro suficiente na gaveta para este reembolso.";
  if (m.includes("pays the difference")) return "O cliente paga a diferença em dinheiro, Pix ou cartão.";
  if (m.includes("insufficient stock")) return "Sem estoque da peça nova.";
  if (m.includes("requires selecting a variant")) return "Escolha a variação da peça nova.";
  if (m.includes("needs the new items")) return "Escolha a peça que o cliente vai levar.";
  if (m.includes("sale not found")) return "Venda não encontrada.";
  if (m.includes("nothing to receive") || m.includes("nothing to inspect")) return "Informe ao menos uma peça.";
  if (m.includes("location not found")) return "Depósito não encontrado.";
  return "Não foi possível concluir. Tente de novo.";
}
