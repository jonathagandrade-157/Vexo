import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Call = { columns: string; filters: [string, ...unknown[]][] };
const calls: Call[] = [];
let script: { data: unknown; error: { code?: string; message: string } | null }[] = [];
let rpcResult: { data: unknown; error: { message: string } | null } = { data: true, error: null };

function builder(columns: string) {
  const call: Call = { columns, filters: [] };
  calls.push(call);
  const chain: Record<string, unknown> = {};
  for (const name of ["eq", "neq", "or", "order", "limit"]) {
    chain[name] = (...args: unknown[]) => {
      call.filters.push([name, ...args]);
      return chain;
    };
  }
  chain.then = (resolve: (value: unknown) => unknown) => resolve(script.shift() ?? { data: [], error: null });
  return chain;
}

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from: () => ({ select: (columns: string) => builder(columns) }),
    rpc: async () => rpcResult,
  }),
}));

import { isDeliveryRouteEnabled, loadDeliveryRoute, toRouteOrder } from "@/features/shipping/delivery-route-data";

const raw = {
  id: "o1",
  order_number: "VX-1",
  status: "PAID",
  customer_name: "Maria",
  customer_phone: "11987654321",
  shipping_address: { street: "Rua A", number: "10" },
  total: "79.90",
  payment_status: "EXTERNAL",
  payment_channel: "external",
  requested_payment_method: "cash",
  cash_change_for: "100.00",
  delivery_out_at: null,
  delivery_done_at: null,
  created_at: "2027-01-02T10:00:00Z",
  delivery_date: "2027-01-02",
  delivery_slot_start: "09:00:00",
  delivery_slot_end: "12:00:00",
};

beforeEach(() => {
  calls.length = 0;
  script = [];
  rpcResult = { data: true, error: null };
});

describe("toRouteOrder", () => {
  it("converte números do banco (texto) e mantém o agendamento", () => {
    expect(toRouteOrder(raw)).toMatchObject({ total: 79.9, cashChangeFor: 100, deliveryDate: "2027-01-02", slotStart: "09:00:00", slotEnd: "12:00:00", requestedPaymentMethod: "cash" });
  });
  it("sem as colunas do agendamento e sem troco: nulos; endereço que não é objeto vira null", () => {
    const { delivery_date: _d, delivery_slot_start: _s, delivery_slot_end: _e, ...plain } = raw;
    const order = toRouteOrder({ ...plain, cash_change_for: null, shipping_address: null });
    expect(order).toMatchObject({ deliveryDate: null, slotStart: null, slotEnd: null, cashChangeFor: null, address: null });
  });
});

describe("loadDeliveryRoute", () => {
  const now = new Date("2027-01-02T15:00:00Z");

  it("lê só pedidos de entrega própria da loja, sem cancelados, com janela de tempo e limite", async () => {
    script = [{ data: [raw], error: null }];
    const result = await loadDeliveryRoute("tenant-1", now);
    expect(result).toEqual({ status: "ok", orders: [expect.objectContaining({ id: "o1", orderNumber: "VX-1" })] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.columns).toContain("delivery_date");
    expect(calls[0]!.filters).toContainEqual(["eq", "tenant_id", "tenant-1"]);
    expect(calls[0]!.filters).toContainEqual(["eq", "shipping_provider", "own_delivery"]);
    expect(calls[0]!.filters).toContainEqual(["neq", "status", "CANCELLED"]);
    expect(calls[0]!.filters).toContainEqual(["limit", 500]);
    const or = calls[0]!.filters.find((f) => f[0] === "or")![1] as string;
    expect(or).toBe("and(delivery_done_at.is.null,created_at.gte.2026-11-03T15:00:00.000Z),delivery_done_at.gte.2betting".replace("2betting", "2026-12-31T15:00:00.000Z"));
  });

  it("colunas do agendamento ainda não existem (42703): repete a leitura sem elas", async () => {
    script = [
      { data: null, error: { code: "42703", message: 'column "delivery_date" does not exist' } },
      { data: [raw], error: null },
    ];
    const result = await loadDeliveryRoute("tenant-1", now);
    expect(result.status).toBe("ok");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.columns).toContain("delivery_date");
    expect(calls[1]!.columns).not.toContain("delivery_date");
  });

  it("qualquer outro erro vira 'error' (sem repetir e sem vazar a mensagem)", async () => {
    script = [{ data: null, error: { code: "42501", message: "permission denied for table orders" } }];
    expect(await loadDeliveryRoute("tenant-1", now)).toEqual({ status: "error" });
    expect(calls).toHaveLength(1);
  });

  it("erro também depois da repetição sem colunas", async () => {
    script = [
      { data: null, error: { code: "42703", message: "x" } },
      { data: null, error: { code: "42703", message: "y" } },
    ];
    expect(await loadDeliveryRoute("tenant-1", now)).toEqual({ status: "error" });
  });
});

describe("isDeliveryRouteEnabled", () => {
  it("só com a resposta verdadeira; função ausente ou erro = desligado", async () => {
    expect(await isDeliveryRouteEnabled("t")).toBe(true);
    rpcResult = { data: false, error: null };
    expect(await isDeliveryRouteEnabled("t")).toBe(false);
    rpcResult = { data: null, error: { message: "function not found" } };
    expect(await isDeliveryRouteEnabled("t")).toBe(false);
    rpcResult = { data: "true", error: null };
    expect(await isDeliveryRouteEnabled("t")).toBe(false);
  });
});
