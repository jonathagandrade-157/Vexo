import { describe, expect, it } from "vitest";

import {
  arpuCents,
  buildFunnel,
  churnPercent,
  countBy,
  filterSalesByChannel,
  filterTenants,
  gmvByChannelByMonth,
  gmvTotals,
  invoiceMonthlyCents,
  isActiveAt,
  lostMrrCents,
  median,
  medianDaysToFirstSale,
  mrrByMonth,
  mrrOfTenants,
  newMrrCents,
  revenueByPlan,
  sellingStoresByMonth,
  storesByMonth,
  summarizeInvoices,
  topSegments,
  topStores,
  trialCohorts,
  variation,
  type MetricsInvoice,
  type MetricsSale,
  type MetricsSubscription,
  type MetricsTenant,
} from "@/features/master/metrics/formulas";
import {
  clearedFilters,
  crossFilterHref,
  filtersToSearchParams,
  hasCrossFilters,
  monthKey,
  monthLabel,
  parseMetricsFilters,
  resolvePeriod,
  seriesMonths,
  startOfBrasiliaDay,
} from "@/features/master/metrics/filters";
import { buildCsv, csvCell } from "@/features/master/metrics/csv";

const NOW = new Date("2026-12-31T15:00:00Z"); // 12:00 de Brasília
const PLAN_A = "11111111-1111-4111-8111-111111111111";
const STORE = "22222222-2222-4222-8222-222222222222";

function sub(over: Partial<MetricsSubscription> = {}): MetricsSubscription {
  return { status: "active", cycle: "monthly", planId: PLAN_A, planName: "Plano A", monthlyPriceCents: 10_000, yearlyPriceCents: 96_000, createdAt: "2026-06-10T12:00:00Z", cancelledAt: null, ...over };
}
function tenant(id: string, over: Partial<MetricsTenant> = {}): MetricsTenant {
  return { id, name: `Loja ${id}`, createdAt: "2026-06-01T12:00:00Z", status: "active", segment: "moda", onboardingCompletedAt: "2026-06-02T12:00:00Z", subscription: sub(), trialStartedAt: null, ...over };
}
function invoice(over: Partial<MetricsInvoice> = {}): MetricsInvoice {
  return {
    tenantId: "t1",
    amountCents: 10_000,
    status: "PAID",
    planName: "Plano A",
    cycle: "monthly",
    periodStart: "2026-10-05T12:00:00Z",
    periodEnd: "2026-11-05T12:00:00Z",
    paidAt: "2026-10-05T12:00:00Z",
    failedAt: null,
    dueAt: "2026-10-05T12:00:00Z",
    ...over,
  };
}
function sale(over: Partial<MetricsSale> = {}): MetricsSale {
  return { tenantId: "t1", channel: "site", at: "2026-12-10T12:00:00Z", cents: 10_000, ...over };
}

describe("filtros: URL ⇄ painel", () => {
  it("sem parâmetros: 30 dias, sem filtro cruzado", () => {
    const { filters, notice } = parseMetricsFilters({});
    expect(filters).toEqual({ period: "30d" });
    expect(notice).toBeNull();
    expect(filtersToSearchParams(filters).toString()).toBe("");
  });

  it("ida e volta: o link compartilha exatamente o mesmo recorte", () => {
    const raw = { periodo: "custom", de: "2026-10-01", ate: "2026-12-15", plano: PLAN_A, situacao: "past_due", segmento: "moda", canal: "shopee", loja: STORE };
    const { filters } = parseMetricsFilters(raw);
    expect(filters).toEqual({ period: "custom", from: "2026-10-01", to: "2026-12-15", plan: PLAN_A, status: "past_due", segment: "moda", channel: "shopee", store: STORE });
    expect(Object.fromEntries(filtersToSearchParams(filters))).toEqual({ periodo: "custom", de: "2026-10-01", ate: "2026-12-15", plano: PLAN_A, situacao: "past_due", segmento: "moda", canal: "shopee", loja: STORE });
    expect(parseMetricsFilters(Object.fromEntries(filtersToSearchParams(filters))).filters).toEqual(filters);
  });

  it("valor desconhecido ou malicioso é ignorado, nunca vai adiante", () => {
    const { filters } = parseMetricsFilters({ periodo: "5y", plano: "1 or 1=1", situacao: "hacked", segmento: "a;drop table", canal: "orkut", loja: "../x" });
    expect(filters).toEqual({ period: "30d" });
  });

  it("parâmetro repetido usa o primeiro valor", () => {
    expect(parseMetricsFilters({ periodo: ["7d", "90d"] }).filters.period).toBe("7d");
  });

  it("intervalo personalizado inválido volta para 30 dias e avisa", () => {
    expect(parseMetricsFilters({ periodo: "custom", de: "2026-12-10", ate: "2026-12-01" })).toMatchObject({ filters: { period: "30d" }, notice: expect.stringContaining("antes da inicial") });
    expect(parseMetricsFilters({ periodo: "custom", de: "2026-12-10" })).toMatchObject({ filters: { period: "30d" }, notice: expect.stringContaining("duas datas") });
    expect(parseMetricsFilters({ periodo: "custom", de: "2026-02-30", ate: "2026-03-05" }).filters.period).toBe("30d");
    expect(parseMetricsFilters({ periodo: "custom", de: "2020-01-01", ate: "2026-12-01" }).notice).toContain("dois anos");
  });

  it("filtro cruzado: clicar liga, clicar de novo desliga, e o período acompanha", () => {
    const base = parseMetricsFilters({ periodo: "90d" }).filters;
    const on = crossFilterHref(base, "segment", "moda");
    expect(on).toBe("/master/metricas?periodo=90d&segmento=moda");
    const onFilters = parseMetricsFilters(Object.fromEntries(new URL(on, "http://x").searchParams)).filters;
    expect(hasCrossFilters(onFilters)).toBe(true);
    expect(crossFilterHref(onFilters, "segment", "moda")).toBe("/master/metricas?periodo=90d");
    expect(crossFilterHref(onFilters, "segment", "calcados")).toBe("/master/metricas?periodo=90d&segmento=calcados");
    expect(crossFilterHref({ period: "30d" }, "channel", "site")).toBe("/master/metricas?canal=site");
  });

  it("limpar filtros mantém só o período", () => {
    const { filters } = parseMetricsFilters({ periodo: "custom", de: "2026-10-01", ate: "2026-10-31", plano: PLAN_A });
    expect(clearedFilters(filters)).toEqual({ period: "custom", from: "2026-10-01", to: "2026-10-31" });
    expect(hasCrossFilters(clearedFilters(filters))).toBe(false);
  });
});

describe("janelas de tempo (dia de Brasília)", () => {
  it("meia-noite de Brasília = 03:00 UTC, mesmo às 23:30 de Brasília", () => {
    expect(new Date(startOfBrasiliaDay(Date.parse("2026-12-31T23:30:00-03:00"))).toISOString()).toBe("2026-12-31T03:00:00.000Z");
    expect(new Date(startOfBrasiliaDay(Date.parse("2027-01-01T01:00:00Z"))).toISOString()).toBe("2026-12-31T03:00:00.000Z");
  });

  it("30 dias: hoje e os 29 anteriores, e a janela anterior tem o mesmo tamanho colada nela", () => {
    const p = resolvePeriod({ period: "30d" }, NOW);
    expect(p.current).toEqual({ from: "2026-12-02T03:00:00.000Z", to: "2027-01-01T03:00:00.000Z" });
    expect(p.previous).toEqual({ from: "2026-11-02T03:00:00.000Z", to: "2026-12-02T03:00:00.000Z" });
    expect(p.days).toBe(30);
  });

  it("12 meses começam no dia 1 do mês de 11 meses atrás", () => {
    const p = resolvePeriod({ period: "12m" }, NOW);
    expect(p.current.from).toBe("2026-01-01T03:00:00.000Z");
    expect(p.previous.to).toBe(p.current.from);
    expect(p.days).toBe(365);
  });

  it("personalizado: as duas datas entram inteiras", () => {
    const p = resolvePeriod({ period: "custom", from: "2026-10-01", to: "2026-10-31" }, NOW);
    expect(p.current).toEqual({ from: "2026-10-01T03:00:00.000Z", to: "2026-11-01T03:00:00.000Z" });
    expect(p.days).toBe(31);
    expect(p.label).toBe("01/10/2026 a 31/10/2026");
  });

  it("mês de Brasília: 01/01 às 01:00 UTC ainda é dezembro", () => {
    expect(monthKey("2027-01-01T01:00:00Z")).toBe("2026-12");
    expect(monthKey("2027-01-01T03:00:00Z")).toBe("2027-01");
    expect(monthLabel("2026-03")).toBe("mar/26");
  });

  it("evolução: no mínimo 6 meses e termina no mês atual", () => {
    const months = seriesMonths(resolvePeriod({ period: "7d" }, NOW), NOW);
    expect(months).toEqual(["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(seriesMonths(resolvePeriod({ period: "12m" }, NOW), NOW)).toHaveLength(12);
    expect(seriesMonths(resolvePeriod({ period: "custom", from: "2024-01-01", to: "2026-12-01" }, NOW), NOW)).toHaveLength(24);
  });
});

describe("variação e divisão por zero", () => {
  it("anterior zerado e atual com valor = novo; os dois zerados = igual; nunca infinito", () => {
    expect(variation(5, 0)).toEqual({ kind: "new" });
    expect(variation(0, 0)).toEqual({ kind: "flat" });
    expect(variation(50, 100)).toEqual({ kind: "change", percent: 50, direction: "down" });
    expect(variation(5, null)).toEqual({ kind: "none" });
  });
});

describe("MRR, ARPU e receita", () => {
  it("MRR atual: mensal pelo preço, anual por 1/12; sem preço fica fora e é contado à parte", () => {
    const tenants = [
      tenant("a"),
      tenant("b", { subscription: sub({ cycle: "yearly", yearlyPriceCents: 100_001 }) }),
      tenant("c", { subscription: sub({ monthlyPriceCents: null }) }),
      tenant("d", { subscription: sub({ status: "past_due" }) }),
      tenant("e", { subscription: null }),
    ];
    const mrr = mrrOfTenants(tenants);
    expect(mrr).toEqual({ cents: 10_000 + 8_333, counted: 2, withoutPrice: 1 });
  });

  it("ARPU: MRR ÷ pagantes; sem pagante não existe (null, não R$ 0,00)", () => {
    expect(arpuCents({ cents: 18_333, counted: 2, withoutPrice: 0 })).toBe(9_167);
    expect(arpuCents({ cents: 0, counted: 0, withoutPrice: 3 })).toBeNull();
  });

  it("fatura anual vale 1/12 arredondado", () => {
    expect(invoiceMonthlyCents({ amountCents: 100_001, cycle: "yearly" })).toBe(8_333);
    expect(invoiceMonthlyCents({ amountCents: 9_990, cycle: "monthly" })).toBe(9_990);
  });

  describe("MRR por mês (faturas pagas que cobrem o fim do mês)", () => {
    const months = ["2026-09", "2026-10", "2026-11", "2026-12"];

    it("período sem nenhuma fatura: tudo zero, sem erro", () => {
      expect(mrrByMonth([], months)).toEqual([0, 0, 0, 0]);
    });

    it("uma loja, faturas mensais em sequência", () => {
      const invoices = [
        invoice({ periodStart: "2026-10-05T12:00:00Z", periodEnd: "2026-11-05T12:00:00Z" }),
        invoice({ periodStart: "2026-11-05T12:00:00Z", periodEnd: "2026-12-05T12:00:00Z", paidAt: "2026-11-05T12:00:00Z" }),
      ];
      // 30/09: nada; 31/10: a primeira; 30/11: a segunda; 31/12: a segunda já acabou (período até 05/12).
      expect(mrrByMonth(invoices, months)).toEqual([0, 10_000, 10_000, 0]);
    });

    it("fatura anual aparece como 1/12 em todos os meses cobertos", () => {
      const invoices = [invoice({ amountCents: 120_000, cycle: "yearly", periodStart: "2026-08-15T12:00:00Z", periodEnd: "2027-08-15T12:00:00Z" })];
      expect(mrrByMonth(invoices, months)).toEqual([10_000, 10_000, 10_000, 10_000]);
    });

    it("só fatura PAGA conta (falhada, pendente e cancelada ficam fora)", () => {
      const invoices = ["FAILED", "PENDING", "CANCELLED"].map((status) => invoice({ status }));
      expect(mrrByMonth(invoices, months)).toEqual([0, 0, 0, 0]);
    });

    it("loja que troca de plano no meio do mês: vale o plano NOVO, nunca a soma dos dois", () => {
      const invoices = [
        invoice({ amountCents: 10_000, planName: "Básico", periodStart: "2026-11-01T12:00:00Z", periodEnd: "2026-12-01T12:00:00Z", paidAt: "2026-11-01T12:00:00Z" }),
        // Upgrade em 15/11: nova fatura (Pro) cobrindo de 15/11 a 15/12. As duas cobrem 30/11.
        invoice({ amountCents: 30_000, planName: "Pro", periodStart: "2026-11-15T12:00:00Z", periodEnd: "2026-12-15T12:00:00Z", paidAt: "2026-11-15T12:00:00Z" }),
      ];
      expect(mrrByMonth(invoices, ["2026-11"])).toEqual([30_000]);
    });

    it("duas lojas somam", () => {
      const invoices = [invoice({ tenantId: "t1" }), invoice({ tenantId: "t2", amountCents: 5_000 })];
      expect(mrrByMonth(invoices, ["2026-10"])).toEqual([15_000]);
    });
  });

  describe("receita por plano", () => {
    const months = ["2026-10", "2026-11"];

    it("agrupa pelo plano gravado na fatura e pelo mês do pagamento", () => {
      const series = revenueByPlan(
        [
          invoice({ planName: "Básico", amountCents: 10_000, paidAt: "2026-10-05T12:00:00Z" }),
          invoice({ planName: "Pro", amountCents: 30_000, paidAt: "2026-10-20T12:00:00Z" }),
          invoice({ planName: "Pro", amountCents: 30_000, paidAt: "2026-11-20T12:00:00Z" }),
          invoice({ planName: null, amountCents: 1_000, paidAt: "2026-11-02T12:00:00Z" }),
          invoice({ status: "FAILED", planName: "Pro", amountCents: 99_999, paidAt: null }),
          invoice({ planName: "Pro", amountCents: 7_000, paidAt: "2025-01-01T12:00:00Z" }), // fora dos meses
        ],
        months,
      );
      expect(series.plans).toEqual(["Pro", "Básico", "Sem plano"]);
      expect(series.values).toEqual({ Pro: [30_000, 30_000], Básico: [10_000, 0], "Sem plano": [0, 1_000] });
      expect(series.totals).toEqual([40_000, 31_000]);
    });

    it("loja que trocou de plano no meio do mês aparece nos dois planos, cada fatura no seu", () => {
      const series = revenueByPlan(
        [
          invoice({ planName: "Básico", amountCents: 10_000, paidAt: "2026-11-01T12:00:00Z" }),
          invoice({ planName: "Pro", amountCents: 20_000, paidAt: "2026-11-15T12:00:00Z" }),
        ],
        ["2026-11"],
      );
      expect(series.values).toEqual({ Pro: [20_000], Básico: [10_000] });
      expect(series.totals).toEqual([30_000]);
    });

    it("sem fatura: nenhuma série e totais zero", () => {
      expect(revenueByPlan([], months)).toMatchObject({ plans: [], totals: [0, 0] });
    });
  });

  it("faturas do período: pagas por paid_at, falhadas por failed_at, em aberto = PENDING vencidas até o fim", () => {
    const window = { from: "2026-12-02T03:00:00.000Z", to: "2027-01-01T03:00:00.000Z" };
    const summary = summarizeInvoices(
      [
        invoice({ status: "PAID", amountCents: 100, paidAt: "2026-12-10T12:00:00Z" }),
        invoice({ status: "PAID", amountCents: 999, paidAt: "2026-11-10T12:00:00Z" }),
        invoice({ status: "FAILED", amountCents: 50, paidAt: null, failedAt: "2026-12-20T12:00:00Z" }),
        invoice({ status: "PENDING", amountCents: 70, paidAt: null, dueAt: "2026-12-05T12:00:00Z" }),
        invoice({ status: "PENDING", amountCents: 80, paidAt: null, dueAt: "2027-02-05T12:00:00Z" }),
      ],
      window,
    );
    expect(summary).toEqual({ paid: { count: 1, cents: 100 }, failed: { count: 1, cents: 50 }, open: { count: 1, cents: 70 } });
  });

  it("MRR novo e perdido pela data de criação e de cancelamento da assinatura", () => {
    const window = { from: "2026-12-02T03:00:00.000Z", to: "2027-01-01T03:00:00.000Z" };
    const tenants = [
      tenant("a", { subscription: sub({ createdAt: "2026-12-10T12:00:00Z" }) }),
      tenant("b", { subscription: sub({ createdAt: "2026-12-11T12:00:00Z", cycle: "yearly", yearlyPriceCents: 120_000 }) }),
      tenant("c", { subscription: sub({ cancelledAt: "2026-12-20T12:00:00Z", status: "cancelled" }) }),
      tenant("d", { subscription: sub({ createdAt: "2026-05-01T12:00:00Z" }) }),
    ];
    expect(newMrrCents(tenants, window)).toBe(10_000 + 10_000);
    expect(lostMrrCents(tenants, window)).toBe(10_000);
  });
});

describe("lojas: ativas, novas, canceladas e churn", () => {
  const tenants = [
    tenant("a", { createdAt: "2026-01-10T12:00:00Z" }),
    tenant("b", { createdAt: "2026-05-10T12:00:00Z", subscription: sub({ status: "cancelled", cancelledAt: "2026-12-15T12:00:00Z" }) }),
    tenant("c", { createdAt: "2026-12-05T12:00:00Z" }),
    tenant("d", { createdAt: "2026-12-06T12:00:00Z", subscription: sub({ status: "cancelled", cancelledAt: "2026-12-20T12:00:00Z" }) }),
    tenant("x", { status: "deleted" }),
  ];
  const window = { from: "2026-12-02T03:00:00.000Z", to: "2027-01-01T03:00:00.000Z" };

  it("ativa no instante: criada até lá e sem cancelamento até lá; apagada nunca", () => {
    expect(isActiveAt(tenants[1]!, "2026-12-14T12:00:00Z")).toBe(true);
    expect(isActiveAt(tenants[1]!, "2026-12-16T12:00:00Z")).toBe(false);
    expect(isActiveAt(tenants[2]!, "2026-12-04T12:00:00Z")).toBe(false);
    expect(isActiveAt(tenants[4]!, "2026-12-16T12:00:00Z")).toBe(false);
  });

  it("por mês: ativas no fim, novas e canceladas", () => {
    const rows = storesByMonth(tenants, ["2026-11", "2026-12"]);
    expect(rows[0]).toEqual({ month: "2026-11", active: 2, created: 0, cancelled: 0 });
    expect(rows[1]).toEqual({ month: "2026-12", active: 2, created: 2, cancelled: 2 });
  });

  it("churn = cancelamentos ÷ ativas no início; loja que nasceu e saiu na janela não entra", () => {
    // Ativas em 02/12: a, b (c e d ainda não existiam). Cancelou b → 1 de 2 = 50%. d cancelou mas nasceu na janela.
    expect(churnPercent(tenants, window)).toEqual({ percent: 50, cancelled: 1, base: 2 });
  });

  it("churn sem nenhuma loja ativa no início: sem taxa (null), nunca 0% nem infinito", () => {
    expect(churnPercent([], window)).toEqual({ percent: null, cancelled: 0, base: 0 });
    expect(churnPercent([tenant("n", { createdAt: "2026-12-20T12:00:00Z" })], window).percent).toBeNull();
  });

  it("churn com uma casa decimal", () => {
    const base = Array.from({ length: 3 }, (_, i) => tenant(`t${i}`, { createdAt: "2026-01-01T12:00:00Z" }));
    base[0] = tenant("t0", { createdAt: "2026-01-01T12:00:00Z", subscription: sub({ cancelledAt: "2026-12-10T12:00:00Z" }) });
    expect(churnPercent(base, window).percent).toBe(33.3);
  });

  it("contagem por segmento e por plano, com rótulo para vazio", () => {
    const rows = countBy([tenant("a", { segment: "moda" }), tenant("b", { segment: "moda" }), tenant("c", { segment: null }), tenant("d", { segment: " " })], (t) => t.segment, "Sem segmento");
    expect(rows).toEqual([
      { key: "moda", count: 2 },
      { key: "Sem segmento", count: 2 },
    ]);
  });

  it("recorte: plano, situação, segmento e loja combinam", () => {
    const list = [tenant("a"), tenant("b", { segment: "calcados" }), tenant("c", { subscription: sub({ status: "past_due", planId: "other" }) })];
    expect(filterTenants(list, { period: "30d", segment: "moda" }).map((t) => t.id)).toEqual(["a", "c"]);
    expect(filterTenants(list, { period: "30d", status: "past_due" }).map((t) => t.id)).toEqual(["c"]);
    expect(filterTenants(list, { period: "30d", plan: PLAN_A, segment: "moda" }).map((t) => t.id)).toEqual(["a"]);
    expect(filterTenants(list, { period: "30d", store: "b" }).map((t) => t.id)).toEqual(["b"]);
    expect(filterTenants(list, { period: "30d" })).toHaveLength(3);
  });
});

describe("trial e ativação", () => {
  it("funil estrito: cada etapa só conta quem passou pela anterior", () => {
    const created = [
      tenant("a", { onboardingCompletedAt: "2026-12-02T12:00:00Z" }),
      tenant("b", { onboardingCompletedAt: "2026-12-02T12:00:00Z" }),
      tenant("c", { onboardingCompletedAt: "2026-12-02T12:00:00Z" }),
      tenant("d", { onboardingCompletedAt: null }),
    ];
    const stages = buildFunnel({ created, withProduct: new Set(["a", "b", "d"]), withSale: new Set(["a", "c", "d"]) });
    // publicadas: a,b,c (3) → com produto: a,b (2) → com venda: a (1) → pagante: a (1).
    expect(stages.map((s) => [s.key, s.count])).toEqual([
      ["created", 4],
      ["published", 3],
      ["product", 2],
      ["sale", 1],
      ["paying", 1],
    ]);
    expect(stages[1]).toMatchObject({ ofPrevious: 75, ofFirst: 75 });
    expect(stages[4]).toMatchObject({ ofPrevious: 100, ofFirst: 25 });
  });

  it("funil sem ninguém: tudo zero e percentuais null (sem divisão por zero)", () => {
    const stages = buildFunnel({ created: [], withProduct: new Set(), withSale: new Set() });
    expect(stages.every((s) => s.count === 0 && s.ofFirst === null && s.ofPrevious === null)).toBe(true);
  });

  it("funil: etapa anterior zerada não gera percentual da seguinte", () => {
    const stages = buildFunnel({ created: [tenant("a", { onboardingCompletedAt: null })], withProduct: new Set(["a"]), withSale: new Set(["a"]) });
    expect(stages[1]).toMatchObject({ count: 0, ofPrevious: 0, ofFirst: 0 });
    expect(stages[2]).toMatchObject({ count: 0, ofPrevious: null });
  });

  it("mediana: ímpar, par e vazio", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it("dias até a primeira venda: só lojas que já venderam; sem nenhuma = null", () => {
    const list = [tenant("a", { createdAt: "2026-12-01T00:00:00Z" }), tenant("b", { createdAt: "2026-12-01T00:00:00Z" }), tenant("c", { createdAt: "2026-12-01T00:00:00Z" })];
    const first = new Map([
      ["a", "2026-12-03T00:00:00Z"],
      ["b", "2026-12-08T00:00:00Z"],
    ]);
    expect(medianDaysToFirstSale(list, first)).toBe(4.5);
    expect(medianDaysToFirstSale(list, new Map())).toBeNull();
  });

  it("coorte do trial por mês de início: convertida = assinatura com acesso hoje", () => {
    const list = [
      tenant("a", { trialStartedAt: "2026-10-05T12:00:00Z" }),
      tenant("b", { trialStartedAt: "2026-10-20T12:00:00Z", subscription: sub({ status: "trialing" }) }),
      tenant("c", { trialStartedAt: "2026-11-02T12:00:00Z", subscription: sub({ status: "past_due" }) }),
      tenant("d", { trialStartedAt: null }),
    ];
    expect(trialCohorts(list, ["2026-09", "2026-10", "2026-11"])).toEqual([
      { month: "2026-09", started: 0, converted: 0, percent: null },
      { month: "2026-10", started: 2, converted: 1, percent: 50 },
      { month: "2026-11", started: 1, converted: 1, percent: 100 },
    ]);
  });
});

describe("GMV das lojas", () => {
  const window = { from: "2026-12-02T03:00:00.000Z", to: "2027-01-01T03:00:00.000Z" };
  const sales = [
    sale({ tenantId: "t1", channel: "site", cents: 10_000, at: "2026-12-10T12:00:00Z" }),
    sale({ tenantId: "t1", channel: "mercadolivre", cents: 20_000, at: "2026-12-11T12:00:00Z" }),
    sale({ tenantId: "t2", channel: "site", cents: 5_001, at: "2026-12-12T12:00:00Z" }),
    sale({ tenantId: "t2", channel: "shopee", cents: 99_999, at: "2026-11-01T12:00:00Z" }),
  ];

  it("total, pedidos e ticket médio do período", () => {
    expect(gmvTotals(sales, window)).toEqual({ cents: 35_001, orders: 3, ticketCents: 11_667 });
  });

  it("período sem venda: zero pedidos e ticket null", () => {
    expect(gmvTotals([], window)).toEqual({ cents: 0, orders: 0, ticketCents: null });
  });

  it("por canal e por mês", () => {
    const series = gmvByChannelByMonth(sales, ["2026-11", "2026-12"]);
    expect(series.channels).toEqual(["shopee", "mercadolivre", "site"]);
    expect(series.values).toEqual({ site: [0, 15_001], mercadolivre: [0, 20_000], shopee: [99_999, 0] });
    expect(series.totals).toEqual([99_999, 35_001]);
  });

  it("canal: o filtro separa as vendas; balcão não tem venda lida e fica vazio", () => {
    expect(filterSalesByChannel(sales, "site")).toHaveLength(2);
    expect(filterSalesByChannel(sales, undefined)).toHaveLength(4);
    expect(filterSalesByChannel(sales, "balcao")).toHaveLength(0);
  });

  it("top lojas: maior valor primeiro, só o período, com limite", () => {
    const names = new Map([
      ["t1", "Loja Um"],
      ["t2", "Loja Dois"],
    ]);
    expect(topStores(sales, window, names, 10)).toEqual([
      { id: "t1", name: "Loja Um", cents: 30_000, orders: 2 },
      { id: "t2", name: "Loja Dois", cents: 5_001, orders: 1 },
    ]);
    expect(topStores(sales, window, names, 1)).toHaveLength(1);
  });

  it("top segmentos e lojas vendendo por mês", () => {
    const segments = new Map<string, string | null>([
      ["t1", "moda"],
      ["t2", null],
    ]);
    expect(topSegments(sales, window, segments)).toEqual([
      { key: "moda", cents: 30_000, orders: 2 },
      { key: "Sem segmento", cents: 5_001, orders: 1 },
    ]);
    expect(sellingStoresByMonth(sales, ["2026-11", "2026-12"])).toEqual([1, 2]);
  });
});

describe("exportação CSV", () => {
  it("células com vírgula, aspas e quebra de linha são protegidas", () => {
    expect(csvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
    expect(csvCell("simples")).toBe("simples");
  });

  it("texto que o Excel leria como fórmula ganha apóstrofo (nome de loja é texto de terceiro)", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("\tabc")).toBe("'\tabc");
  });

  it("número e null: número sai puro (inclusive negativo) e null sai vazio", () => {
    expect(csvCell(-12.5)).toBe("-12,5");
    expect(csvCell(null)).toBe("");
    expect(csvCell(1234)).toBe("1234");
  });

  it("monta com cabeçalho, ponto e vírgula e BOM para o Excel em português", () => {
    const csv = buildCsv(["Mês", "Valor"], [["dez/26", 10.5], ["=Loja", null]]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1)).toBe("Mês;Valor\r\ndez/26;10,5\r\n'=Loja;\r\n");
  });
});
