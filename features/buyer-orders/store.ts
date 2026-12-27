import type { PublicTenant, StorefrontResolution } from "@/features/storefront/resolve-tenant";

/**
 * Loja em que o "Meus pedidos" funciona: a pronta e também a bloqueada por
 * cobrança (são pedidos já feitos, como a página do pedido). Uma regra só,
 * usada pela página e pelas ações: o que a tela mostra, a ação aceita.
 */
export function buyerOrdersTenant(resolution: StorefrontResolution): PublicTenant | null {
  return resolution.status === "ready" || resolution.status === "billing_blocked" ? resolution.tenant : null;
}
