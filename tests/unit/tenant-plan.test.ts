import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { getTenantCommercialContext, hasFeature } from "@/features/commercial/tenant-plan";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * `subscriptions` tem duas FKs para `plans` (plan_id e pending_plan_id).
 * Embed sem nome de relação é recusado pelo PostgREST (PGRST201) e o plano
 * some: todo recurso do plano aparecia travado no painel.
 */
describe("contexto comercial da loja", () => {
  it("embute o plano ATUAL pela FK explícita e lê os recursos dele", async () => {
    const selects: string[] = [];
    const from = vi.fn((table: string) => {
      const chain = {
        select: (columns: string) => {
          selects.push(`${table}:${columns}`);
          return chain;
        },
        eq: () => chain,
        maybeSingle: () =>
          Promise.resolve(
            columns(table).includes("!subscriptions_plan_id_fkey")
              ? { data: { plan_id: "plan-pro", plans: { slug: "pro", name: "Pro" } }, error: null }
              : { data: null, error: { code: "PGRST201", message: "more than one relationship was found" } },
          ),
        then: (resolve: (v: unknown) => void) => resolve({ data: [{ features: { key: "customers" } }, { features: [{ key: "vexo_ai" }] }], error: null }),
      };
      return chain;
    });
    const columns = (table: string) => selects.filter((s) => s.startsWith(`${table}:`)).at(-1) ?? "";
    const rpc = vi.fn((fn: string) => Promise.resolve({ data: fn === "tenant_access_status" ? "ACTIVE" : 100, error: null }));
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from, rpc } as never);

    const context = await getTenantCommercialContext("tenant-1");
    expect(selects[0]).toBe("subscriptions:plan_id, plans!subscriptions_plan_id_fkey(slug, name)");
    expect(context.planSlug).toBe("pro");
    expect(hasFeature(context, "customers")).toBe(true);
    expect(hasFeature(context, "vexo_ai")).toBe(true);
    expect(hasFeature(context, "api_access")).toBe(false);
  });
});
