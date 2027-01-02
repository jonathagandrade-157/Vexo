import { z } from "zod";

/**
 * Inventário (JON-187): físico, reservado e disponível, depósitos,
 * contagem, perdas, avarias, reservas e transferências.
 */

export type InventoryActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

/** Explicação de cada movimento, na língua do lojista. */
export const MOVEMENT_EXPLANATIONS: Record<string, string> = {
  opening_balance: "Saldo de abertura: o estoque que o item já tinha passou a ser controlado por depósito.",
  external: "Cancelamento ou ajuste feito no produto (site, PDV ou canal de venda).",
  sale: "Venda: a peça saiu para o cliente.",
  sale_reversal: "Venda estornada: a peça voltou ao estoque.",
  purchase_receipt: "Entrada de compra recebida do fornecedor.",
  purchase_return: "Devolução ao fornecedor.",
  reservation: "Reserva: a peça continua no depósito, mas não fica à venda.",
  reservation_release: "Reserva liberada: a peça voltou a ficar à venda.",
  reservation_consumed: "Reserva concluída: a peça separada saiu do depósito.",
  loss: "Perda: a peça saiu do depósito e da venda.",
  damage: "Avaria: a peça danificada saiu do depósito e da venda.",
  transfer_out: "Transferência: saiu deste depósito para outro (o total não muda).",
  transfer_in: "Transferência: chegou de outro depósito (o total não muda).",
  count_adjustment: "Ajuste de contagem aprovado: diferença entre o contado e o sistema.",
  after_sales_exchange: "Troca: a peça nova saiu para o cliente.",
  after_sales_restock: "Devolução de cliente: a peça apta voltou à venda.",
  warranty_replacement: "Troca em garantia: a peça de reposição saiu do estoque.",
};

export const COUNT_STATUS_LABELS: Record<string, string> = {
  open: "Em contagem",
  submitted: "Aguardando revisão",
  approved: "Aprovada",
  rejected: "Recusada",
};

const quantity = z.coerce.number().int("Use números inteiros.").min(1, "Informe ao menos 1.").max(1_000_000, "Quantidade alta demais.");
const item = { productId: z.string().uuid(), variantId: z.string().uuid().nullable() };

export const reserveSchema = z.object({ ...item, quantity, reason: z.string().trim().min(1, "Informe o motivo.").max(200), reference: z.string().trim().max(120).optional() });
export const writeOffSchema = z.object({
  ...item,
  locationId: z.string().uuid("Escolha o depósito."),
  quantity,
  kind: z.enum(["loss", "damage"]),
  note: z.string().trim().min(1, "Descreva o que aconteceu.").max(500),
});
export const transferSchema = z
  .object({ ...item, from: z.string().uuid("Escolha a origem."), to: z.string().uuid("Escolha o destino."), quantity, note: z.string().trim().max(500).optional() })
  .refine((v) => v.from !== v.to, { message: "Origem e destino precisam ser diferentes.", path: ["to"] });
export const locationSchema = z.object({ name: z.string().trim().min(1, "Informe o nome do depósito.").max(80, "Use até 80 caracteres.") });

export type ReserveInput = z.input<typeof reserveSchema>;
export type WriteOffInput = z.input<typeof writeOffSchema>;
export type TransferInput = z.input<typeof transferSchema>;

export function describeInventoryError(message: string): string {
  if (message.includes("erp_controls_stock")) return "O estoque desta loja é controlado pelo sistema de gestão conectado. Faça a mudança por lá.";
  if (message.includes("insufficient available stock")) return "Não há disponível suficiente para reservar.";
  if (message.includes("insufficient physical stock")) return "O depósito escolhido não tem essa quantidade.";
  if (message.includes("units are reserved")) return "Parte das peças está reservada. Libere a reserva antes de dar baixa.";
  if (message.includes("location still has stock")) return "Transfira o estoque antes de desativar este depósito.";
  if (message.includes("stock_locations_tenant_name")) return "Já existe um depósito com esse nome.";
  if (message.includes("count is not open")) return "Esta contagem já foi enviada.";
  if (message.includes("count is not waiting")) return "Esta contagem não está aguardando revisão.";
  if (message.includes("reservation is not active")) return "Esta reserva já foi encerrada.";
  if (message.includes("item without stock control")) return "Item sem controle de estoque nesta loja.";
  if (message.includes("location not found")) return "Depósito não encontrado.";
  if (message.includes("insufficient permission")) return "Você não tem permissão para esta ação.";
  return "Não foi possível concluir. Tente de novo.";
}
