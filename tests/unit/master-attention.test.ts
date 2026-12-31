/**
 * JON-266 D — contas do painel MASTER: MRR, variação contra o período anterior e ordem de urgência.
 * Inclui propriedade com semente fixa (sem dependência nova): o mesmo caso falho se repete.
 */
import { describe, expect, it } from "vitest";

import {
  ATTENTION_ORDER,
  attentionRank,
  comparisonWindows,
  conversionPercent,
  daysSince,
  daysUntil,
  sortChannelErrors,
  sortFailedPayments,
  sortOverdue,
  sortTrials,
  subscriptionMrrCents,
  summarizeMrr,
  toCents,
  variation,
  variationText,
  type BillingCycle,
  type PlanPrices,
} from "@/features/master/attention";

const NOW = new Date("2026-12-31T12:00:00Z");

/** Gerador determinístico (mulberry32) — a semente vai na mensagem de falha. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("toCents", () => {
  it("não deixa o ponto flutuante virar centavo errado", () => {
    expect(toCents(19.9)).toBe(1990);
    expect(toCents(0.29)).toBe(29);
    expect(toCents(1234.56)).toBe(123456);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(0)).toBe(0);
  });
});

describe("subscriptionMrrCents", () => {
  const prices: PlanPrices = { monthlyPrice: 99.9, yearlyPrice: 958.8 };
  it("só assinatura ativa entra", () => {
    for (const status of ["trialing", "past_due", "cancelled", "expired", "suspended"]) {
      expect(subscriptionMrrCents(status, "monthly", prices)).toBeNull();
    }
    expect(subscriptionMrrCents("active", "monthly", prices)).toBe(9990);
  });
  it("anual vale 1/12 do preço anual, arredondado para o centavo", () => {
    expect(subscriptionMrrCents("active", "yearly", prices)).toBe(7990);
    expect(subscriptionMrrCents("active", "yearly", { monthlyPrice: null, yearlyPrice: 100 })).toBe(833);
  });
  it("sem ciclo usa o preço mensal; sem preço fica de fora, nunca vira zero", () => {
    expect(subscriptionMrrCents("active", null, prices)).toBe(9990);
    expect(subscriptionMrrCents("active", "monthly", { monthlyPrice: null, yearlyPrice: 10 })).toBeNull();
    expect(subscriptionMrrCents("active", "yearly", { monthlyPrice: 10, yearlyPrice: null })).toBeNull();
  });
  it("plano gratuito (preço 0 definido) conta como zero, diferente de sem preço", () => {
    expect(subscriptionMrrCents("active", "monthly", { monthlyPrice: 0, yearlyPrice: null })).toBe(0);
    const summary = summarizeMrr([
      { status: "active", cycle: "monthly", prices: { monthlyPrice: 0, yearlyPrice: null } },
      { status: "active", cycle: "monthly", prices: { monthlyPrice: null, yearlyPrice: null } },
    ]);
    expect(summary).toEqual({ cents: 0, counted: 1, withoutPrice: 1 });
  });
});

describe("summarizeMrr (propriedade)", () => {
  it("a soma bate com a conta linha a linha e nunca perde assinatura: counted + withoutPrice = ativas", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const rand = rng(seed);
      const rows = Array.from({ length: Math.floor(rand() * 40) }, () => {
        const statuses = ["active", "active", "active", "past_due", "cancelled", "trialing"] as const;
        const cycle: BillingCycle | null = [null, "monthly", "yearly"][Math.floor(rand() * 3)] as BillingCycle | null;
        const price = (): number | null => (rand() < 0.2 ? null : Math.round(rand() * 100000) / 100);
        return { status: statuses[Math.floor(rand() * statuses.length)]!, cycle, prices: { monthlyPrice: price(), yearlyPrice: price() } };
      });
      const summary = summarizeMrr(rows);
      let expected = 0;
      let counted = 0;
      let without = 0;
      for (const row of rows) {
        if (row.status !== "active") continue;
        const value = subscriptionMrrCents(row.status, row.cycle, row.prices);
        if (value === null) without += 1;
        else {
          expected += value;
          counted += 1;
        }
      }
      const active = rows.filter((row) => row.status === "active").length;
      expect(summary, `semente ${seed}`).toEqual({ cents: expected, counted, withoutPrice: without });
      expect(summary.counted + summary.withoutPrice, `semente ${seed}`).toBe(active);
      expect(Number.isInteger(summary.cents), `semente ${seed}`).toBe(true);
    }
  });
});

describe("variation", () => {
  it("sem dado do período anterior não é zero nem 0%", () => {
    expect(variation(10, null)).toEqual({ kind: "none" });
    expect(variationText({ kind: "none" }, 30)).toBe("Sem dado do período anterior");
  });
  it("período anterior zerado é 'novo' ou 'igual', nunca infinito", () => {
    expect(variation(5, 0)).toEqual({ kind: "new" });
    expect(variation(0, 0)).toEqual({ kind: "flat" });
    expect(variation(7, 7)).toEqual({ kind: "flat" });
  });
  it("sobe e desce com o percentual arredondado", () => {
    expect(variation(150, 100)).toEqual({ kind: "change", percent: 50, direction: "up" });
    expect(variation(1, 3)).toEqual({ kind: "change", percent: 67, direction: "down" });
    expect(variationText(variation(150, 100), 30)).toBe("+50% contra os 30 dias anteriores");
    expect(variationText(variation(50, 100), 30)).toBe("−50% contra os 30 dias anteriores");
  });
  it("propriedade: a direção sempre acompanha o sinal da diferença e o percentual nunca é negativo", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const rand = rng(seed);
      const current = Math.floor(rand() * 1000);
      const previous = 1 + Math.floor(rand() * 1000);
      const v = variation(current, previous);
      if (current === previous) expect(v.kind, `semente ${seed}`).toBe("flat");
      else if (v.kind === "change") {
        expect(v.direction, `semente ${seed}`).toBe(current > previous ? "up" : "down");
        expect(v.percent, `semente ${seed}`).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe("datas e janelas", () => {
  it("dias até o fim do trial arredondam para cima: ainda vale o último dia", () => {
    expect(daysUntil("2026-12-31T13:00:00Z", NOW)).toBe(1);
    expect(daysUntil("2027-01-07T12:00:00Z", NOW)).toBe(7);
    expect(daysUntil("2027-01-07T12:00:01Z", NOW)).toBe(8);
  });
  it("dias de atraso arredondam para baixo e nunca ficam negativos", () => {
    expect(daysSince("2026-12-29T13:00:00Z", NOW)).toBe(1);
    expect(daysSince("2026-12-31T08:00:00Z", NOW)).toBe(0);
    expect(daysSince("2027-01-03T00:00:00Z", NOW)).toBe(0);
  });
  it("as duas janelas são contíguas e do mesmo tamanho", () => {
    const w = comparisonWindows(NOW, 30);
    expect(w.current.to).toBe(NOW.toISOString());
    expect(w.previous.to).toBe(w.current.from);
    expect(new Date(w.current.to).getTime() - new Date(w.current.from).getTime()).toBe(new Date(w.previous.to).getTime() - new Date(w.previous.from).getTime());
  });
  it("conversão: sem trial encerrado é 'sem dado'; nunca passa de 100%", () => {
    expect(conversionPercent(0, 0)).toBeNull();
    expect(conversionPercent(4, 1)).toBe(25);
    expect(conversionPercent(3, 5)).toBe(100);
  });
});

describe("ordem de urgência", () => {
  it("atraso, cobrança que falhou, canal com erro, trial", () => {
    expect([...ATTENTION_ORDER]).toEqual(["overdue", "failed_payment", "channel_error", "trial_ending"]);
    expect(attentionRank("overdue")).toBeLessThan(attentionRank("failed_payment"));
    expect(attentionRank("failed_payment")).toBeLessThan(attentionRank("channel_error"));
    expect(attentionRank("channel_error")).toBeLessThan(attentionRank("trial_ending"));
  });
  it("dentro de cada grupo, o mais urgente primeiro", () => {
    expect(
      sortOverdue([
        { tenantId: "a", tenantName: "A", planName: null, daysOverdue: 2, amountCents: 100 },
        { tenantId: "b", tenantName: "B", planName: null, daysOverdue: 9, amountCents: null },
        { tenantId: "c", tenantName: "C", planName: null, daysOverdue: 9, amountCents: 5000 },
      ]).map((i) => i.tenantId),
    ).toEqual(["c", "b", "a"]);
    expect(
      sortFailedPayments([
        { tenantId: "a", tenantName: "A", failedAt: "2026-12-30T00:00:00Z", amountCents: 1, reason: null },
        { tenantId: "b", tenantName: "B", failedAt: "2026-12-20T00:00:00Z", amountCents: 1, reason: null },
      ]).map((i) => i.tenantId),
    ).toEqual(["b", "a"]);
    expect(
      sortChannelErrors([
        { tenantId: "a", tenantName: "A", channel: "shopee", kind: "sync_failed", errorCode: "x", since: "2026-12-01T00:00:00Z" },
        { tenantId: "b", tenantName: "B", channel: "mercadolivre", kind: "needs_reconnection", errorCode: null, since: "2026-12-29T00:00:00Z" },
      ]).map((i) => i.tenantId),
    ).toEqual(["b", "a"]);
    expect(
      sortTrials([
        { tenantId: "a", tenantName: "A", endsAt: "2027-01-05T00:00:00Z", daysLeft: 5 },
        { tenantId: "b", tenantName: "B", endsAt: "2027-01-01T00:00:00Z", daysLeft: 1 },
      ]).map((i) => i.tenantId),
    ).toEqual(["b", "a"]);
  });
});
