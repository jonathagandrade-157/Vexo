/** Conector de ERP (JON-192): rótulos e mensagens do painel. */

export const RECORD_STATUS_LABELS: Record<string, string> = {
  pending: "Na fila",
  processing: "Enviando",
  succeeded: "Concluído",
  failed: "Falhou — nova tentativa agendada",
  review: "Precisa de revisão",
  dead: "Parado após 6 tentativas",
};
export const RECORD_KIND_LABELS: Record<string, string> = {
  catalog_item: "Catálogo (entrada)",
  sale: "Venda (saída)",
  stock_event: "Movimento de estoque (saída)",
};
export const SOURCE_LABELS: Record<string, string> = { site_order: "Site", pos_sale: "PDV", stock_event: "Estoque", erp_item: "ERP" };

export const ERROR_LABELS: Record<string, string> = {
  unavailable: "ERP indisponível",
  lost_response: "ERP não respondeu (reenvio seguro com a mesma chave)",
  not_found_local: "Produto não existe na Only Seller",
  ambiguous_match: "Correspondência ambígua",
  already_linked: "Já vinculado a outro item",
  variants_missing: "Variações sem correspondência",
  item_not_linked: "Item sem vínculo com o ERP",
  invalid_item: "Item inválido",
  source_missing: "Origem não existe mais",
  unexpected: "Falha inesperada",
};

export function displayErpErrorDetail(code: string | null, message: string | null): string | null {
  if (code === "ambiguous_match" && message === "As variações do item estão em produtos diferentes na VEXO.") {
    return "As variações do item estão em produtos diferentes na Only Seller.";
  }
  if (code === "not_found_local" && message === "Produto não encontrado na VEXO. Com o catálogo controlado pela VEXO, o conector só vincula itens existentes.") {
    return "Produto não encontrado na Only Seller. Com o catálogo controlado pela Only Seller, o conector só vincula itens existentes.";
  }
  if (code === "variants_missing") {
    return message?.replace(/^Variações sem correspondência na VEXO: /, "Variações sem correspondência na Only Seller: ") ?? null;
  }
  return message;
}

export function describeConnectorError(message: string | undefined): string {
  const m = message ?? "";
  if (m.includes("store already has an erp connection")) return "Esta loja já tem uma conexão de ERP.";
  if (m.includes("no erp connection")) return "Conecte um ERP primeiro.";
  if (m.includes("insufficient permission") || m.includes("42501")) return "Você não tem permissão para esta ação.";
  if (m.includes("erp transport: unavailable")) return "ERP indisponível agora. Nada foi perdido: tente de novo em instantes.";
  if (m.includes("erp transport")) return "O ERP não respondeu. Tente de novo.";
  return "Não foi possível concluir. Tente de novo.";
}

export function summarizeSync(s: { processed: number; succeeded: number; retry: number; review: number; stopped: string }): string {
  if (s.processed === 0) return "Nada pendente para enviar ou aplicar.";
  const parts = [`${s.succeeded} concluído(s)`];
  if (s.review) parts.push(`${s.review} para revisão`);
  if (s.retry) parts.push(`${s.retry} com nova tentativa agendada`);
  return parts.join(", ") + (s.stopped === "unavailable" ? ". O ERP ficou indisponível; o restante segue na fila." : ".");
}
