/**
 * JON-222 "Meus pedidos": cookies e sessão do comprador. O cookie do
 * navegador é reaproveitado (só renova o prazo); a sessão vale só na loja
 * em que nasceu e para de valer quando encerrada ou vencida.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = new Map<string, string>();
const setCalls: { name: string; value: string; maxAge?: number }[] = [];
let row: Record<string, unknown> | null = null;
const eqs: [string, unknown][] = [];

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string, options: { maxAge?: number }) => {
      jar.set(name, value);
      setCalls.push({ name, value, maxAge: options.maxAge });
    },
    delete: (name: string) => jar.delete(name),
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServiceRoleClient: () => {
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        eqs.push([column, value]);
        return builder;
      },
      maybeSingle: async () => ({ data: row && eqs.some(([c, v]) => c === "tenant_id" && v === row!.tenant_id) ? row : null, error: null }),
    };
    return { from: () => builder };
  },
}));

const { browserBinding, readBuyerSession } = await import("@/features/buyer-orders/session");
const { sha256Hex } = await import("@/features/buyer-orders/crypto");

describe("cookie do navegador", () => {
  beforeEach(() => {
    jar.clear();
    setCalls.length = 0;
  });

  it("sem cookie: cria um; com cookie: reaproveita o mesmo valor e só renova o prazo", async () => {
    const first = await browserBinding("loja");
    const value = jar.get("vexo_buyer_browser_loja")!;
    expect(first).toBe(sha256Hex(value));
    const second = await browserBinding("loja");
    expect(second).toBe(first);
    expect(setCalls.map((call) => call.value)).toEqual([value, value]);
    expect(setCalls.every((call) => call.maxAge === 15 * 60)).toBe(true);
  });

  it("valor fora do formato é trocado por um novo", async () => {
    jar.set("vexo_buyer_browser_loja", "curto");
    await browserBinding("loja");
    expect(jar.get("vexo_buyer_browser_loja")).not.toBe("curto");
    expect(jar.get("vexo_buyer_browser_loja")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("sessão do comprador", () => {
  const future = new Date(Date.now() + 60_000).toISOString();
  beforeEach(() => {
    jar.clear();
    eqs.length = 0;
    jar.set("vexo_buyer_session_loja", "segredo");
  });

  it("válida na loja em que nasceu", async () => {
    row = { id: "s1", email: "ana@example.test", tenant_id: "t1", expires_at: future, revoked_at: null };
    expect(await readBuyerSession("loja", "t1")).toEqual({ id: "s1", email: "ana@example.test" });
    expect(eqs).toContainEqual(["token_hash", sha256Hex("segredo")]);
  });

  it("de outra loja: não vale (a busca filtra pela loja)", async () => {
    row = { id: "s1", email: "ana@example.test", tenant_id: "t1", expires_at: future, revoked_at: null };
    expect(await readBuyerSession("loja", "t2")).toBeNull();
  });

  it("encerrada ou vencida: não vale", async () => {
    row = { id: "s1", email: "ana@example.test", tenant_id: "t1", expires_at: future, revoked_at: new Date().toISOString() };
    expect(await readBuyerSession("loja", "t1")).toBeNull();
    row = { id: "s1", email: "ana@example.test", tenant_id: "t1", expires_at: new Date(Date.now() - 1000).toISOString(), revoked_at: null };
    expect(await readBuyerSession("loja", "t1")).toBeNull();
  });
});
