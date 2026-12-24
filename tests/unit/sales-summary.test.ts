import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ rpc }) }));

import { getSalesSummary } from "@/features/painel/sales-summary";
import { formatCents, parseSalesPeriod, salesPeriodParam } from "@/features/painel/sales-summary-logic";

function row(channel: string, sold: string, count: number, extra: Partial<Record<string, unknown>> = {}) {
  return { channel, sold_amount: sold, sold_count: String(count), review_amount: "0", review_count: "0", other_currency_count: "0", last_sale_at: null, ...extra };
}

describe("resumo de vendas do painel", () => {
  beforeEach(() => rpc.mockReset());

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
});
