import { z } from "zod";

/** Dados com autoridade configurável, na ordem de exibição. */
export const ERP_DOMAINS = ["catalog", "price", "stock", "fiscal", "finance"] as const;
export type ErpDomain = (typeof ERP_DOMAINS)[number];
export type ErpAuthority = "vexo" | "erp";
export type ErpMode = "native" | "connected";
export type ErpAuthorities = Record<ErpDomain, ErpAuthority>;

export const ERP_DOMAIN_LABELS: Record<ErpDomain, { title: string; hint: string }> = {
  catalog: { title: "Catálogo", hint: "Produtos, variações, fotos e descrições" },
  price: { title: "Preço", hint: "Preço de venda e promoções" },
  stock: { title: "Estoque", hint: "Saldo oficial por variação" },
  fiscal: { title: "Fiscal", hint: "Notas fiscais e tributos" },
  finance: { title: "Financeiro", hint: "Contas a pagar, a receber e conciliação" },
};

export const NATIVE_AUTHORITIES: ErpAuthorities = { catalog: "vexo", price: "vexo", stock: "vexo", fiscal: "vexo", finance: "vexo" };

const authority = z.enum(["vexo", "erp"]);
export const erpModeChangeSchema = z
  .object({
    mode: z.enum(["native", "connected"]),
    erpName: z.string().trim().max(80).optional(),
    authorities: z.object({ catalog: authority, price: authority, stock: authority, fiscal: authority, finance: authority }),
    resolution: z.enum(["keep_vexo", "use_erp"]).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.mode !== "connected") return;
    if (!v.erpName) ctx.addIssue({ code: "custom", path: ["erpName"], message: "Informe o nome do ERP." });
    if (!Object.values(v.authorities).includes("erp")) {
      ctx.addIssue({ code: "custom", path: ["authorities"], message: "Escolha ao menos um dado controlado pelo ERP." });
    }
  });
export type ErpModeChangeInput = z.infer<typeof erpModeChangeSchema>;

export interface ErpSettings {
  mode: ErpMode;
  erpName: string | null;
  authorities: ErpAuthorities;
  pendingEvents: number;
}

export interface ErpDivergence {
  inventoryId: string;
  productId: string;
  variantId: string | null;
  label: string;
  vexoQuantity: number;
  erpQuantity: number | null;
  pendingDelta: number;
  reason: "missing_erp_balance" | "different_balance" | "unconfirmed_movements";
}

export interface ErpPreview {
  stockAuthorityChanges: boolean;
  divergences: ErpDivergence[];
}

export interface ErpModeChange {
  id: string;
  fromMode: ErpMode;
  toMode: ErpMode;
  erpName: string | null;
  divergences: number;
  resolution: "keep_vexo" | "use_erp" | null;
  changedByName: string | null;
  createdAt: string;
}

export type ErpActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

export const ERP_DIVERGENCE_REASONS: Record<ErpDivergence["reason"], string> = {
  missing_erp_balance: "O ERP ainda não enviou o saldo deste item",
  different_balance: "Saldos diferentes",
  unconfirmed_movements: "Vendas ou ajustes ainda não confirmados pelo ERP",
};

export function describeErpError(message: string): string {
  if (message.includes("divergences_require_resolution")) return "Há saldos divergentes: escolha qual valor manter antes de trocar.";
  if (message.includes("erp balance missing")) return "O ERP ainda não enviou o saldo de todos os itens: mantenha o saldo da Only Seller ou aguarde o envio.";
  if (message.includes("insufficient permission")) return "Você não tem permissão para esta ação.";
  if (message.includes("tenant_erp_settings_connected_has_erp")) return "No modo conectado, informe o ERP e ao menos um dado controlado por ele.";
  return "Não foi possível concluir. Tente de novo.";
}

/**
 * JON-192: com catálogo ou preço controlado pelo ERP, o banco recusa a edição
 * local (`catalog_controlled_by_erp` / `price_controlled_by_erp`).
 */
export function erpAuthorityMessage(message: string | null | undefined): string | null {
  if (!message) return null;
  if (message.includes("price_controlled_by_erp")) return "O preço deste produto é controlado pelo ERP conectado. Altere no ERP; a Only Seller atualiza na próxima sincronização.";
  if (message.includes("catalog_controlled_by_erp")) return "O catálogo é controlado pelo ERP conectado. Cadastre ou altere o produto no ERP e importe o catálogo.";
  return null;
}
