/**
 * Número de série e garantia (JON-196): rótulos, normalização e mensagens.
 * Sem dependência de servidor — usado pelas telas e pelas actions.
 */
import { brasiliaDateISO } from "@/lib/date/brasilia";

export const SERIAL_STATUS_LABELS: Record<string, string> = {
  in_stock: "Em estoque",
  sold: "Vendida",
  defective: "Defeituosa",
  returned_supplier: "Devolvida ao fornecedor",
};

export const SERIAL_EVENT_LABELS: Record<string, string> = {
  received: "Entrada no estoque",
  sold: "Vendida",
  returned: "Voltou ao estoque",
  warranty_opened: "Garantia aberta",
  diagnosed: "Diagnóstico",
  repaired: "Reparada",
  replaced_out: "Substituída",
  replaced_in: "Entregue como substituta",
  rejected: "Garantia recusada",
  returned_supplier: "Devolvida ao fornecedor",
};

export const WARRANTY_STATUS_LABELS: Record<string, string> = {
  open: "Aberto",
  in_service: "Em atendimento",
  resolved: "Resolvido",
};

export const WARRANTY_RESOLUTION_LABELS: Record<string, string> = {
  repaired: "Reparado",
  replaced: "Unidade trocada",
  rejected: "Recusado",
};

export const WARRANTY_RESOLUTIONS = ["repaired", "replaced", "rejected"] as const;
export type WarrantyResolution = (typeof WARRANTY_RESOLUTIONS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Mesma regra do banco: sem espaços, maiúsculas. */
export function normalizeSerial(value: string): string {
  return value.trim().replace(/\s+/g, "").toUpperCase();
}

/** Uma série por linha (ou separadas por vírgula/ponto e vírgula); vazias somem; repetidas acusam erro. */
export function parseSerialList(text: string): { serials: string[]; error?: string } {
  const serials = text
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (serials.length === 0) return { serials, error: "Informe ao menos um número de série." };
  if (serials.length > 500) return { serials, error: "Registre no máximo 500 séries por vez." };
  const invalid = serials.find((s) => normalizeSerial(s).length < 3 || normalizeSerial(s).length > 80);
  if (invalid) return { serials, error: `Número de série inválido: ${invalid}` };
  const seen = new Set<string>();
  for (const s of serials) {
    const n = normalizeSerial(s);
    if (seen.has(n)) return { serials, error: `Número de série repetido na lista: ${s}` };
    seen.add(n);
  }
  return { serials };
}

export function parseWarrantyMonths(value: string | number): number | null {
  const n = typeof value === "number" ? value : Number.parseInt(String(value).trim() || "0", 10);
  if (!Number.isInteger(n) || n < 0 || n > 120) return null;
  return n;
}

export function warrantyLabel(until: string | null, today = new Date()): string {
  if (!until) return "Sem garantia";
  const [y, m, d] = until.split("-").map(Number);
  const formatted = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
  const iso = brasiliaDateISO(today); // vale até o fim do dia em Brasília, como no banco
  return until >= iso ? `Garantia até ${formatted}` : `Garantia vencida em ${formatted}`;
}

export function describeSerialError(message: string | undefined): string {
  const text = message ?? "";
  if (text.includes("insufficient permission")) return "Sua função não permite esta ação.";
  if (text.includes("store is not active")) return "A loja não está ativa.";
  if (text.includes("does not track serial")) return "Este produto não está marcado para rastrear número de série.";
  if (text.includes("already has serial numbers")) return "O produto já tem séries em estoque ou vendidas; o rastreio não pode ser desligado.";
  // Duas entradas da mesma série ao mesmo tempo: a segunda bate no índice único.
  if (text.includes("duplicate key") && text.includes("product_serials")) return "Um dos números de série já está cadastrado.";
  const already = /serial number already registered: (.+)$/.exec(text);
  if (already) return `O número de série ${already[1]} já está cadastrado.`;
  if (text.includes("more serial numbers than units in stock")) return "Há mais números de série do que unidades no estoque. Registre a entrada da compra primeiro.";
  if (text.includes("repeated serial")) return "Há números de série repetidos na lista.";
  if (text.includes("invalid serial")) return "Número de série inválido (3 a 80 caracteres).";
  if (text.includes("variant does not belong")) return "Escolha a variação do produto.";
  const missing = /serial number not found: (.+)$/.exec(text);
  if (missing) return `Número de série ${missing[1]} não cadastrado para este produto.`;
  const taken = /serial number not available: (.+)$/.exec(text);
  if (taken) return `O número de série ${taken[1]} já foi vendido ou não está em estoque.`;
  const variant = /serial number belongs to another variation: (.+)$/.exec(text);
  if (variant) return `O número de série ${variant[1]} é de outra variação.`;
  if (text.includes("more serial numbers than units sold")) return "Há mais séries do que unidades vendidas nesta linha.";
  if (text.includes("sale not found")) return "Venda não encontrada.";
  if (text.includes("sale item not found")) return "Item da venda não encontrado.";
  if (text.includes("only sold units have warranty")) return "Só unidades vendidas têm garantia.";
  if (text.includes("open warranty claim")) return "Esta unidade já tem um atendimento de garantia aberto.";
  if (text.includes("describe the problem")) return "Descreva o problema relatado pelo cliente.";
  if (text.includes("describe the diagnosis")) return "Descreva o diagnóstico.";
  if (text.includes("already resolved")) return "Este atendimento já foi resolvido.";
  if (text.includes("out of warranty")) return "Fora da garantia: a unidade não pode ser trocada por garantia.";
  if (text.includes("explain why")) return "Explique o motivo da recusa.";
  if (text.includes("replacement serial number not found")) return "Número de série da unidade substituta não encontrado.";
  if (text.includes("replacement serial number not available")) return "A unidade substituta precisa estar em estoque e ser da mesma variação.";
  if (text.includes("no unit available")) return "Sem unidade disponível para a troca.";
  if (text.includes("only defective")) return "Só unidades defeituosas voltam ao fornecedor.";
  if (text.includes("is not sold")) return "Esta unidade não está vendida.";
  if (text.includes("return the unit to stock first")) return "Registre primeiro a devolução da peça no pós-venda; depois volte a série ao estoque.";
  if (text.includes("serial number not found")) return "Número de série não encontrado.";
  if (text.includes("warranty claim not found")) return "Atendimento não encontrado.";
  if (text.includes("purchase order not found")) return "Pedido de compra não encontrado.";
  if (text.includes("product not found")) return "Produto não encontrado.";
  if (text.includes("invalid warranty")) return "Garantia em meses: de 0 a 120.";
  return "Não foi possível concluir. Tente de novo.";
}
