import { z } from "zod";

export type PurchaseStatus = "ordered" | "partially_received" | "received" | "closed" | "cancelled";

export const PURCHASE_STATUS_LABELS: Record<PurchaseStatus, string> = {
  ordered: "Aguardando entrega",
  partially_received: "Recebido em parte",
  received: "Recebido",
  closed: "Encerrado",
  cancelled: "Cancelado",
};

export function formatCents(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** "12,50" | "12.50" | "1.234,56" → centavos; null se inválido. */
export function parseMoneyToCents(value: string): number | null {
  const raw = value.trim().replace(/\s|R\$/g, "");
  if (!raw) return null;
  const normalized = raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Math.round(Number(normalized) * 100);
}

const uuid = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000_000);

export const supplierSchema = z.object({
  id: uuid.nullable().optional(),
  name: z.string().trim().min(1, "Informe o nome.").max(160),
  document: z
    .string()
    .trim()
    .max(20)
    .optional()
    .refine((v) => !v || [11, 14].includes(v.replace(/\D/g, "").length), "CPF ou CNPJ inválido."),
  email: z.string().trim().max(200).email("E-mail inválido.").optional().or(z.literal("")),
  phone: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(1000).optional(),
});
export type SupplierInput = z.infer<typeof supplierSchema>;

export const purchaseOrderSchema = z.object({
  supplierId: uuid,
  items: z
    .array(z.object({ productId: uuid, variantId: uuid.nullable(), quantity: z.number().int().min(1).max(1_000_000), unitCostCents: cents }))
    .min(1, "Adicione ao menos um item.")
    .max(300),
  freightCents: cents,
  expectedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  paymentTermsDays: z.array(z.number().int().min(0).max(365)).min(1).max(12),
  notes: z.string().trim().max(1000).optional(),
});
export type PurchaseOrderInput = z.infer<typeof purchaseOrderSchema>;

/** "30/60/90" ou "0" → [30, 60, 90]. */
export function parsePaymentTerms(value: string): number[] | null {
  const parts = value
    .split(/[\s/,;]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return [0];
  if (parts.length > 12 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 365)) return null;
  return parts.map(Number);
}

export const receiveSchema = z.object({
  orderId: uuid,
  idempotencyKey: z.string().min(8).max(120),
  location: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(1000).optional(),
  lines: z
    .array(z.object({ itemId: uuid, received: z.number().int().min(0), rejected: z.number().int().min(0), reason: z.string().trim().max(300).optional() }))
    .transform((lines) => lines.filter((l) => l.received + l.rejected > 0))
    .refine((lines) => lines.length > 0, "Informe ao menos uma quantidade."),
});
export type ReceiveInput = z.input<typeof receiveSchema>;

export const returnSchema = z.object({
  orderId: uuid,
  idempotencyKey: z.string().min(8).max(120),
  itemId: uuid,
  quantity: z.number().int().min(1),
  reason: z.string().trim().max(300).optional(),
});
export type ReturnInput = z.infer<typeof returnSchema>;

export type PurchaseActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

export function describePurchaseError(message: string): string {
  if (message.includes("quantity above what is still pending")) return "Quantidade acima do que falta receber.";
  if (message.includes("quantity above what was received")) return "Quantidade acima do que foi recebido.";
  if (message.includes("insufficient_stock")) return "Estoque atual menor que a quantidade a devolver.";
  if (message.includes("not open for receiving") || message.includes("not open for this store")) return "Este pedido não está mais aberto.";
  if (message.includes("missing its variation")) return "Escolha a variação de cada produto.";
  if (message.includes("suppliers_tenant_document")) return "Já existe um fornecedor com este CPF/CNPJ.";
  if (message.includes("insufficient permission")) return "Você não tem permissão para esta ação.";
  if (message.includes("supplier not found")) return "Fornecedor não encontrado.";
  return "Não foi possível concluir. Tente de novo.";
}
