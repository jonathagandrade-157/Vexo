import { describe, expect, it } from "vitest";

import { formatCents } from "@/features/finance/finance-schema";
import { buildSaleProfit, missingCostMessage, profitHeadline, type MarginOrderPayload, type SaleProfit } from "@/features/margin/sale-profit-logic";

const plain = (text: string) => text.replace(/\u00a0/g, " ");

function payload(overrides: Partial<MarginOrderPayload> = {}): MarginOrderPayload {
  // Venda do Mercado Livre da JON-193: R$ 100 de itens, R$ 45 de mercadoria, 14% de comissão e R$ 6 de frete.
  return {
    margin_id: "m-1",
    source_type: "channel_order",
    channel: "mercadolivre",
    reference: "2000001",
    sold_at: "2026-12-30T12:00:00Z",
    status: "active",
    captured_late: false,
    has_rule: true,
    withheld: true,
    gross_cents: 10000,
    discount_cents: 0,
    shipping_charged_cents: 0,
    returned_cents: 0,
    net_revenue_cents: 10000,
    cost_cents: 4500,
    missing_cost_lines: 0,
    commission_cents: 1400,
    fixed_fee_cents: 0,
    shipping_cost_cents: 600,
    contribution_cents: 3500,
    lines: [
      { id: "l-1", position: 1, origin: "sale", product_id: "p-1", variant_id: null, label: "Livro", sku: "LIV-1", quantity: 1, unit_price_cents: 6000, unit_cost_cents: 2700, returned_quantity: 0, restocked_quantity: 0 },
      { id: "l-2", position: 2, origin: "sale", product_id: "p-2", variant_id: null, label: "Garrafa", sku: null, quantity: 1, unit_price_cents: 4000, unit_cost_cents: 1800, returned_quantity: 0, restocked_quantity: 0 },
    ],
    ...overrides,
  };
}

function ok(p: MarginOrderPayload): SaleProfit {
  const result = buildSaleProfit(p);
  if (result.state !== "ok") throw new Error("esperava uma conta válida");
  return result;
}

describe("lucro de uma venda: a conta aberta", () => {
  it("mostra o valor do banco e uma conta que fecha centavo a centavo", () => {
    const profit = ok(payload());
    expect(profit.profitCents).toBe(3500);
    expect(profit.outcome).toBe("profit");
    expect(plain(profitHeadline(profit, formatCents))).toBe("Nesta venda sobrou R$ 35,00");
    // Quem lê soma os sinais: o resultado é exatamente o que o banco informou.
    const signed = profit.rows.filter((r) => r.key !== "net_revenue" && r.key !== "profit").reduce((sum, r) => sum + (r.sign === "−" ? -r.cents : r.cents), 0);
    expect(signed).toBe(profit.profitCents);
    expect(profit.marginPercent).toBe("35,0%");
    expect(profit.channelLabel).toBe("Mercado Livre");
  });

  it("junta comissão e taxa fixa em 'taxas do canal' e deixa o frete da loja à parte", () => {
    const profit = ok(payload({ commission_cents: 1000, fixed_fee_cents: 400, net_revenue_cents: 10000, contribution_cents: 3500 }));
    expect(profit.rows.find((r) => r.key === "fees")?.cents).toBe(1400);
    expect(profit.rows.find((r) => r.key === "shipping_cost")?.cents).toBe(600);
  });

  it("desconto, frete cobrado e devolução entram na receita líquida", () => {
    const profit = ok(
      payload({
        gross_cents: 20000,
        discount_cents: 1500,
        shipping_charged_cents: 1000,
        returned_cents: 4000,
        net_revenue_cents: 15500,
        cost_cents: 6000,
        commission_cents: 0,
        fixed_fee_cents: 0,
        shipping_cost_cents: 500,
        contribution_cents: 9000,
      }),
    );
    expect(profit.rows.find((r) => r.key === "net_revenue")?.cents).toBe(15500);
    expect(profit.profitCents).toBe(9000);
  });

  it("os números que não fecham com o banco não viram tela: 'inconsistent'", () => {
    expect(buildSaleProfit(payload({ contribution_cents: 3501 })).state).toBe("inconsistent");
    expect(buildSaleProfit(payload({ net_revenue_cents: 9999 })).state).toBe("inconsistent");
    expect(buildSaleProfit(payload({ status: "estranho" })).state).toBe("inconsistent");
  });
});

describe("lucro de uma venda: custo que falta", () => {
  const withMissing = () =>
    payload({
      cost_cents: 2700,
      missing_cost_lines: 1,
      contribution_cents: 6700,
      commission_cents: 0,
      net_revenue_cents: 10000,
      shipping_cost_cents: 600,
      lines: [
        { id: "l-1", position: 1, origin: "sale", product_id: "p-1", variant_id: null, label: "Livro", sku: "LIV-1", quantity: 1, unit_price_cents: 6000, unit_cost_cents: 2700, returned_quantity: 0, restocked_quantity: 0 },
        { id: "l-2", position: 2, origin: "sale", product_id: "p-2", variant_id: null, label: "Garrafa", sku: null, quantity: 2, unit_price_cents: 2000, unit_cost_cents: null, returned_quantity: 0, restocked_quantity: 0 },
      ],
    });

  it("avisa quantos itens estão sem custo e diz quais são, com o produto para abrir", () => {
    const profit = ok(withMissing());
    expect(profit.missingCostCount).toBe(1);
    expect(missingCostMessage(profit.missingCostCount)).toBe("Falta o custo de 1 item");
    expect(profit.missingCostItems).toEqual([{ lineId: "l-2", label: "Garrafa", sku: null, quantity: 2, productId: "p-2" }]);
  });

  it("o plural fala 'itens' e sem falta não há aviso", () => {
    expect(missingCostMessage(3)).toBe("Falta o custo de 3 itens");
    expect(missingCostMessage(0)).toBeNull();
    expect(ok(payload()).missingCostItems).toEqual([]);
  });

  it("item sem custo que voltou inteiro ao estoque não conta como falta", () => {
    const p = withMissing();
    p.lines![1]!.returned_quantity = 2;
    p.lines![1]!.restocked_quantity = 2;
    p.missing_cost_lines = 0;
    expect(ok(p).missingCostItems).toEqual([]);
  });

  it("linha sem produto no catálogo ainda aparece, só sem o atalho", () => {
    const p = withMissing();
    p.lines![1]!.product_id = null;
    expect(ok(p).missingCostItems[0]).toMatchObject({ label: "Garrafa", productId: null });
  });
});

describe("lucro de uma venda: outros resultados e situações", () => {
  it("prejuízo vira 'faltou', com o valor positivo", () => {
    const profit = ok(payload({ cost_cents: 9500, contribution_cents: -1500 }));
    expect(profit.outcome).toBe("loss");
    expect(plain(profitHeadline(profit, formatCents))).toBe("Nesta venda faltou R$ 15,00");
  });

  it("venda que fechou no zero diz R$ 0,00", () => {
    const profit = ok(payload({ cost_cents: 8000, contribution_cents: 0 }));
    expect(profit.outcome).toBe("even");
    expect(plain(profitHeadline(profit, formatCents))).toBe("Nesta venda sobrou R$ 0,00");
  });

  it("venda cancelada ou estornada não entra no lucro e a manchete não traz valor", () => {
    expect(profitHeadline(ok(payload({ status: "cancelled" })), formatCents)).toBe("Venda cancelada: não entra no lucro");
    expect(profitHeadline(ok(payload({ status: "refunded" })), formatCents)).toBe("Venda estornada: não entra no lucro");
  });

  it("registra venda calculada depois e canal sem regra de taxa", () => {
    const profit = ok(payload({ captured_late: true, has_rule: false }));
    expect(profit.lateCapture).toBe(true);
    expect(profit.withoutFeeRule).toBe(true);
  });

  it("sem receita não há porcentagem, e sem linhas não há item faltando", () => {
    const profit = ok(payload({ gross_cents: 0, net_revenue_cents: 0, cost_cents: 0, commission_cents: 0, shipping_cost_cents: 0, contribution_cents: 0, lines: null }));
    expect(profit.marginPercent).toBeNull();
    expect(profit.missingCostItems).toEqual([]);
  });

  it("linhas que valem zero (desconto, devolução, taxas) ficam marcadas para sumir da conta", () => {
    const rows = ok(payload()).rows;
    const hidden = rows.filter((r) => r.hideWhenZero && r.cents === 0).map((r) => r.key);
    expect(hidden).toEqual(["discount", "shipping_charged", "returned"]);
    expect(rows.filter((r) => !r.hideWhenZero).map((r) => r.key)).toEqual(["items", "net_revenue", "cost", "profit"]);
  });
});
