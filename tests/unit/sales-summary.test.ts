import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
let connections: { data: unknown; error: unknown } = { data: [], error: null };
const connectionFilters: unknown[][] = [];
const from = (table: string) => {
  const builder = {
    select: () => builder,
    eq: (...args: unknown[]) => (connectionFilters.push(["eq", table, ...args]), builder),
    neq: (...args: unknown[]) => (connectionFilters.push(["neq", table, ...args]), builder),
    then: (accept: (value: unknown) => unknown) => Promise.resolve(connections).then(accept),
  };
  return builder;
};
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ rpc, from }) }));

import { getSalesSummary } from "@/features/painel/sales-summary";
import { formatCents, parseSalesPeriod, salesPeriodParam, visibleSalesChannels } from "@/features/painel/sales-summary-logic";

function row(channel: string, sold: string, count: number, extra: Partial<Record<string, unknown>> = {}) {
  return { channel, sold_amount: sold, sold_count: String(count), review_amount: "0", review_count: "0", other_currency_count: "0", last_sale_at: null, ...extra };
}

describe("resumo de vendas do painel", () => {
  beforeEach(() => {
    rpc.mockReset();
    connections = { data: [], error: null };
    connectionFilters.length = 0;
  });

  it("soma os canais em centavos (10 + 20 + 0 = 30, sem erro de ponto flutuante)", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "has_permission"
        ? { data: true }
        : {
            data: [
              row("online", "0.10", 1, { last_sale_at: "2026-12-22T10:00:00Z" }),
              row("pdv", "0.20", 1),
              row("mercadolivre", "0.00", 0),
              row("shopee", "10.00", 1, { last_sale_at: "2026-12-22T12:00:00Z", review_amount: "5.00", review_count: "1" }),
              row("tiktokshop", "19.70", 2, { other_currency_count: "1" }),
            ],
          },
    );
    const s = await getSalesSummary("t1", "today");
    expect(s).not.toBeNull();
    expect(s!.totalCents).toBe(3000);
    expect(s!.totalCount).toBe(5);
    expect(s!.reviewCents).toBe(500);
    expect(s!.otherCurrencyCount).toBe(1);
    expect(s!.lastSaleAt).toBe("2026-12-22T12:00:00Z");
    expect(s!.channels.map((c) => c.channel)).toEqual(["online", "pdv", "mercadolivre", "shopee", "tiktokshop"]);
    expect(rpc).toHaveBeenCalledWith("sales_summary", { p_tenant_id: "t1", p_period: "today" });
  });

  it("sem reports.view não consulta valores", async () => {
    rpc.mockResolvedValue({ data: false });
    expect(await getSalesSummary("t1", "month")).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("erro do banco vira estado de falha, sem números inventados", async () => {
    rpc.mockImplementation(async (fn: string) => (fn === "has_permission" ? { data: true } : { data: null, error: { message: "boom" } }));
    const s = await getSalesSummary("t1", "7d");
    expect(s).toMatchObject({ failed: true, totalCents: 0, channels: [] });
  });

  it("período da URL e formatação em reais", () => {
    expect(parseSalesPeriod(undefined)).toBe("today");
    expect(parseSalesPeriod("7d")).toBe("7d");
    expect(parseSalesPeriod(["mes"])).toBe("month");
    expect(parseSalesPeriod("qualquer")).toBe("today");
    expect(salesPeriodParam("month")).toBe("mes");
    expect(formatCents(4000).replace(/\s/g, " ")).toBe("R$ 40,00");
  });

  it("o card mostra a loja online sempre; PDV e marketplaces só ligados ou com venda no período; o total soma todos", async () => {
    connections = { data: [{ channel: "shopee" }], error: null };
    rpc.mockImplementation(async (fn: string) =>
      fn === "has_permission"
        ? { data: true }
        : { data: [row("online", "0", 0), row("pdv", "0", 0), row("mercadolivre", "15.00", 1), row("shopee", "0", 0), row("tiktokshop", "0", 0)], error: null },
    );
    const s = (await getSalesSummary("t1", "today"))!;
    expect(connectionFilters).toEqual([["eq", "sales_channel_connections", "tenant_id", "t1"], ["neq", "sales_channel_connections", "status", "disconnected"]]);
    expect(s.connected).toEqual(["shopee"]);
    expect(visibleSalesChannels(s).map((c) => c.channel)).toEqual(["online", "mercadolivre", "shopee"]);
    expect(s.totalCents).toBe(1500);
  });

  it("conexões que não deu para ler: o canal com venda continua no card", async () => {
    connections = { data: null, error: { code: "42501" } };
    rpc.mockImplementation(async (fn: string) =>
      fn === "has_permission" ? { data: true } : { data: [row("online", "0", 0), row("pdv", "30.00", 2), row("tiktokshop", "0", 0)], error: null },
    );
    const s = (await getSalesSummary("t1", "7d"))!;
    expect(s.connected).toEqual([]);
    expect(visibleSalesChannels(s).map((c) => c.channel)).toEqual(["online", "pdv"]);
  });
});
