"use server";

import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * JON-266 F — busca rápida (Ctrl+K) por produto, pedido e cliente DO PRÓPRIO
 * tenant. O tenant vem só da sessão (nunca do cliente), cada fonte exige a
 * permissão da página correspondente e a RLS continua sendo a autoridade. No
 * máximo `LIMIT` resultados por fonte; consulta curta (< 2 caracteres) não
 * consulta o banco.
 */
export interface PanelSearchHit {
  kind: "produto" | "pedido" | "cliente";
  id: string;
  title: string;
  detail: string;
  href: string;
}

const LIMIT = 4;
const MIN_LENGTH = 2;
const MAX_LENGTH = 80;

function cleanTerm(raw: string): string {
  return raw
    .replace(/[,()]/g, " ")
    .replace(/[%_\\]/g, (c) => `\\${c}`)
    .trim()
    .slice(0, MAX_LENGTH);
}

export async function searchPanelAction(input: { query: string }): Promise<{ ok: true; hits: PanelSearchHit[] } | { ok: false }> {
  const term = cleanTerm(typeof input?.query === "string" ? input.query : "");
  if (term.length < MIN_LENGTH) return { ok: true, hits: [] };

  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { ok: false };
  const tenantId = membership.tenant.id;

  const can = async (key: string) => {
    const { data } = await supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: key });
    return data === true;
  };
  const [canProducts, canOrders, canCustomers] = await Promise.all([can("products.view"), can("orders.view"), can("customers.view")]);

  const digits = term.replace(/\D/g, "");
  const [products, orders, customers] = await Promise.all([
    canProducts
      ? supabase.from("products").select("id, name").eq("tenant_id", tenantId).ilike("name", `%${term}%`).order("created_at", { ascending: false }).limit(LIMIT)
      : Promise.resolve({ data: null }),
    canOrders
      ? supabase
          .from("orders")
          .select("id, order_number, customer_name")
          .eq("tenant_id", tenantId)
          .or(`order_number.ilike.%${term}%,customer_name.ilike.%${term}%`)
          .order("created_at", { ascending: false })
          .limit(LIMIT)
      : Promise.resolve({ data: null }),
    canCustomers
      ? supabase
          .from("customers")
          .select("id, name, email")
          .eq("tenant_id", tenantId)
          .or([`name.ilike.%${term}%`, `email.ilike.%${term.toLowerCase()}%`, ...(digits.length >= 4 ? [`phone.ilike.%${digits}%`] : [])].join(","))
          .limit(LIMIT)
      : Promise.resolve({ data: null }),
  ]);

  const hits: PanelSearchHit[] = [
    ...((products.data ?? []) as { id: string; name: string }[]).map((p) => ({
      kind: "produto" as const,
      id: p.id,
      title: p.name,
      detail: "Produto",
      href: `/painel/produtos/${p.id}/editar`,
    })),
    ...((orders.data ?? []) as { id: string; order_number: string; customer_name: string }[]).map((o) => ({
      kind: "pedido" as const,
      id: o.id,
      title: `Pedido ${o.order_number}`,
      detail: o.customer_name,
      href: `/painel/pedidos/${o.id}`,
    })),
    ...((customers.data ?? []) as { id: string; name: string; email: string | null }[]).map((c) => ({
      kind: "cliente" as const,
      id: c.id,
      title: c.name,
      detail: c.email ?? "Cliente",
      href: `/painel/clientes/${c.id}`,
    })),
  ];
  return { ok: true, hits };
}
