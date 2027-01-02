import "server-only";

import * as Sentry from "@sentry/nextjs";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

/**
 * Chamada logo depois que o pedido é criado. O carrinho deixa de ser "abandonado" e o contato é APAGADO da linha
 * (minimização: só fica o que a taxa de recuperação precisa). Nunca atrapalha a compra: qualquer falha vira log.
 * Sem o rascunho SQL aplicado a tabela não existe; o erro é esperado e ignorado.
 */
export async function markAbandonedCartOrdered(tenantId: string, cartId: string, orderId: string): Promise<void> {
  try {
    const { error } = await createSupabaseServiceRoleClient()
      .from("abandoned_carts")
      .update({ order_id: orderId, ordered_at: new Date().toISOString(), contact_email: null, contact_phone: null })
      .eq("tenant_id", tenantId)
      .eq("cart_id", cartId)
      .is("order_id", null);
    // 42P01 = tabela ainda não existe (rascunho fora do banco); PGRST205 = o mesmo, visto pelo PostgREST.
    if (error && error.code !== "42P01" && error.code !== "PGRST205") Sentry.captureException(new Error("Falha ao baixar o carrinho abandonado."), { extra: { code: error.code } });
  } catch (cause) {
    Sentry.captureException(cause);
  }
}
