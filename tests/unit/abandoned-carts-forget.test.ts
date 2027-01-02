import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * R-1 — exclusão pedida pelo cliente (link "apagar meus dados"). Antes, a falha da exclusão era ignorada e a tela dizia
 * "Pronto, apagamos" com os dados ainda guardados. Agora só confirma quando o banco aceitou.
 */

const deleteResult = vi.fn();
const calls: { table: string; filters: [string, unknown][] }[] = [];

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({}),
  createSupabaseServiceRoleClient: () => ({
    from: (table: string) => {
      const entry = { table, filters: [] as [string, unknown][] };
      calls.push(entry);
      const chain = {
        delete: () => chain,
        eq: (column: string, value: unknown) => {
          entry.filters.push([column, value]);
          return chain;
        },
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(deleteResult()).then(resolve, reject),
      };
      return chain;
    },
  }),
}));
vi.mock("@/features/storefront/resolve-tenant", () => ({
  resolveStorefrontTenant: async (slug: string) => (slug === "loja" ? { status: "ready", tenant: { id: "t1", slug: "loja" } } : { status: "not_found" }),
}));
vi.mock("@/features/abandoned-carts/data", () => ({
  isAbandonedCartRecoveryEnabled: async () => true,
  verifyCartLink: (_purpose: string, _tenant: string, _id: string, token: string) => (token === "bom" ? "valid" : token === "velho" ? "expired" : "invalid"),
  toRecord: (row: unknown) => row,
}));
vi.mock("@/features/cart/data", () => ({ getCart: async () => ({ items: [], subtotal: 0 }) }));
vi.mock("@/features/cart/ownership", () => ({ getOwnedActiveCart: async () => null }));
vi.mock("@/features/cart/cart-cookie", () => ({ setCartCredentials: async () => undefined }));
vi.mock("@/features/painel/current-tenant", () => ({ getCurrentMembership: async () => null }));
vi.mock("@/features/storefront/own-domain", () => ({ isOwnDomainRequest: async () => false, storePagePath: (slug: string, path: string) => `/loja/${slug}${path}` }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));

const RECORD = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  deleteResult.mockReset();
  calls.length = 0;
});

describe("R-1: forgetAbandonedCartAction", () => {
  it("banco recusou a exclusão: responde 'failed', nunca 'deleted'", async () => {
    deleteResult.mockReturnValue({ data: null, error: { message: "falha simulada" } });
    const { forgetAbandonedCartAction } = await import("@/features/abandoned-carts/actions");
    await expect(forgetAbandonedCartAction("loja", RECORD, "bom")).resolves.toEqual({ status: "failed" });
  });

  it("banco aceitou: 'deleted', apagando só o registro desta loja", async () => {
    deleteResult.mockReturnValue({ data: null, error: null });
    const { forgetAbandonedCartAction } = await import("@/features/abandoned-carts/actions");
    await expect(forgetAbandonedCartAction("loja", RECORD, "bom")).resolves.toEqual({ status: "deleted" });
    expect(calls).toEqual([{ table: "abandoned_carts", filters: [["tenant_id", "t1"], ["id", RECORD]] }]);
  });

  it("link inválido ou vencido não apaga nada", async () => {
    const { forgetAbandonedCartAction } = await import("@/features/abandoned-carts/actions");
    await expect(forgetAbandonedCartAction("loja", RECORD, "errado")).resolves.toEqual({ status: "invalid" });
    await expect(forgetAbandonedCartAction("loja", RECORD, "velho")).resolves.toEqual({ status: "expired" });
    await expect(forgetAbandonedCartAction("outra", RECORD, "bom")).resolves.toEqual({ status: "invalid" });
    expect(calls).toEqual([]);
  });
});
