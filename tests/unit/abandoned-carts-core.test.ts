import { describe, expect, it } from "vitest";

import {
  ABANDON_AFTER_MS,
  buildReminderMessage,
  buildReminderWhatsappLink,
  cartStatus,
  liveKey,
  listAbandoned,
  normalizeContactWithConsent,
  parsePeriod,
  planResume,
  resumeNoticeFor,
  resumeNoticeText,
  summarize,
  summarizeItems,
  type AbandonedCartRecord,
  type LiveProductState,
} from "@/features/abandoned-carts/core";

const now = new Date("2027-01-10T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const H = 60 * 60 * 1000;
const D = 24 * H;

function record(over: Partial<AbandonedCartRecord> = {}): AbandonedCartRecord {
  return {
    id: "r1",
    createdAt: ago(3 * H),
    updatedAt: ago(2 * H),
    contactEmail: "a@b.com",
    contactPhone: "5511987654321",
    total: 100,
    items: [],
    step: "checkout",
    remindedAt: null,
    orderId: null,
    orderedAt: null,
    ...over,
  };
}

describe("estado do carrinho", () => {
  it("só conta como abandonado depois de 1 hora sem pedido", () => {
    expect(cartStatus(record({ updatedAt: ago(ABANDON_AFTER_MS - 1) }), now)).toBe("in_progress");
    expect(cartStatus(record({ updatedAt: ago(ABANDON_AFTER_MS) }), now)).toBe("abandoned");
  });

  it("vira pedido: sai da lista; recuperado só se o pedido veio depois do lembrete", () => {
    expect(cartStatus(record({ orderId: "o1", orderedAt: ago(H) }), now)).toBe("converted");
    expect(cartStatus(record({ orderId: "o1", orderedAt: ago(H), remindedAt: ago(2 * H) }), now)).toBe("recovered");
    expect(cartStatus(record({ orderId: "o1", orderedAt: ago(3 * H), remindedAt: ago(2 * H) }), now)).toBe("converted");
  });
});

describe("resumo e taxa de recuperação", () => {
  const records = [
    record({ id: "a", total: 100 }),
    record({ id: "b", total: 50.55, remindedAt: ago(H) }),
    record({ id: "c", total: 200, remindedAt: ago(5 * H), orderId: "o", orderedAt: ago(H) }),
    record({ id: "d", total: 70, orderId: "o2", orderedAt: ago(H) }),
    record({ id: "e", total: 999, updatedAt: ago(10 * D) }),
    record({ id: "f", total: 30, updatedAt: ago(10 * 60 * 1000) }),
  ];

  it("valor em risco soma só os abandonados sem pedido, no período", () => {
    const s = summarize(records, now, 7);
    expect(s.abandonedCount).toBe(2);
    expect(s.valueAtRisk).toBe(150.55);
  });

  it("taxa = recuperados / lembrados; nada lembrado dá null, não 0%", () => {
    const s = summarize(records, now, 7);
    expect(s.remindedCount).toBe(2);
    expect(s.recoveredCount).toBe(1);
    expect(s.recoveredValue).toBe(200);
    expect(s.recoveryRate).toBe(0.5);
    expect(summarize([record()], now, 30).recoveryRate).toBeNull();
    expect(summarize([], now, 30)).toMatchObject({ abandonedCount: 0, valueAtRisk: 0, recoveryRate: null });
  });

  it("o filtro de período muda o resultado (7 × 30 dias)", () => {
    expect(summarize(records, now, 7).abandonedCount).toBe(2);
    expect(summarize(records, now, 30).abandonedCount).toBe(3);
  });

  it("a lista traz só abandonados, do mais recente ao mais antigo", () => {
    const list = listAbandoned(records, now, 30);
    expect(list.map((r) => r.id)).toEqual(["a", "b", "e"]);
  });

  it("período inválido volta para 30 dias", () => {
    expect(parsePeriod("7")).toBe(7);
    expect(parsePeriod("30")).toBe(30);
    expect(parsePeriod("999")).toBe(30);
    expect(parsePeriod(undefined)).toBe(30);
    expect(parsePeriod(["7", "30"])).toBe(7);
  });
});

describe("LGPD: consentimento", () => {
  it("sem aceite não sai nada, mesmo com e-mail e telefone válidos", () => {
    expect(normalizeContactWithConsent({ consent: false, email: "a@b.com", phone: "11987654321" })).toBeNull();
    expect(normalizeContactWithConsent({ consent: undefined as unknown as boolean, email: "a@b.com" })).toBeNull();
  });

  it("com aceite guarda só o que é utilizável", () => {
    expect(normalizeContactWithConsent({ consent: true, email: " Ana@Loja.COM ", phone: "(11) 98765-4321" })).toEqual({ email: "ana@loja.com", phone: "5511987654321" });
    expect(normalizeContactWithConsent({ consent: true, email: "nao-e-email", phone: "11987654321" })).toEqual({ email: null, phone: "5511987654321" });
    expect(normalizeContactWithConsent({ consent: true, email: "a@b.com", phone: "123" })).toEqual({ email: "a@b.com", phone: null });
  });

  it("aceite sem nenhum contato válido não grava", () => {
    expect(normalizeContactWithConsent({ consent: true, email: "x", phone: "1" })).toBeNull();
    expect(normalizeContactWithConsent({ consent: true })).toBeNull();
  });
});

describe("lembrete pelo WhatsApp", () => {
  const message = buildReminderMessage({ storeName: "Loja Teste", resumeUrl: "https://x.test/retomar?c=1&t=2", forgetUrl: "https://x.test/lembrete?c=1&t=3" });

  it("a mensagem leva o link de retomada, o prazo e o jeito de apagar, e nenhum preço", () => {
    expect(message).toContain("https://x.test/retomar?c=1&t=2");
    expect(message).toContain("7 dias");
    expect(message).toContain("https://x.test/lembrete?c=1&t=3");
    expect(message).not.toMatch(/R\$/);
  });

  it("monta o wa.me para o telefone do cliente com a mensagem codificada; sem telefone, sem link", () => {
    const link = buildReminderWhatsappLink("5511987654321", message);
    expect(link?.startsWith("https://wa.me/5511987654321?text=")).toBe(true);
    expect(decodeURIComponent(link!.split("?text=")[1]!)).toBe(message);
    expect(buildReminderWhatsappLink(null, message)).toBeNull();
    expect(buildReminderWhatsappLink("123", message)).toBeNull();
  });

  it("resume os itens", () => {
    const item = (n: string, q: number) => ({ productId: n, variantId: null, name: n, variantLabel: null, quantity: q });
    expect(summarizeItems([])).toBe("Sem itens");
    expect(summarizeItems([item("A", 1), item("B", 2), item("C", 1)])).toBe("1× A, 2× B e mais 1");
  });
});

describe("retomada refaz o carrinho com o estoque de hoje", () => {
  const item = (id: string, qty: number, variantId: string | null = null) => ({ productId: id, variantId, name: `P${id}`, variantLabel: null, quantity: qty });
  const live = new Map<string, LiveProductState>([
    [liveKey("1", null), { active: true, stock: null }],
    [liveKey("2", null), { active: true, stock: 2 }],
    [liveKey("3", null), { active: true, stock: 0 }],
    [liveKey("4", null), { active: false, stock: 10 }],
    [liveKey("5", "v"), { active: true, stock: 5 }],
  ]);

  it("mantém disponíveis, limita ao estoque, tira esgotados e inativos, e some com o que não existe mais", () => {
    const plan = planResume([item("1", 3), item("2", 5), item("3", 1), item("4", 1), item("9", 1), item("5", 1, "v")], live);
    expect(plan.keep.map((k) => [k.productId, k.quantity])).toEqual([["1", 3], ["2", 2], ["5", 1]]);
    expect(plan.reduced).toEqual([{ name: "P2", from: 5, to: 2 }]);
    expect(plan.dropped).toEqual([
      { name: "P3", reason: "out_of_stock" },
      { name: "P4", reason: "unavailable" },
      { name: "P9", reason: "unavailable" },
    ]);
  });

  it("variante diferente da guardada não é aceita como o mesmo item", () => {
    expect(planResume([item("5", 1, "outra")], live).keep).toEqual([]);
  });

  it("quantidade absurda é limitada a 99 e nunca abaixo de 1", () => {
    expect(planResume([item("1", 5000)], live).keep[0]?.quantity).toBe(99);
    expect(planResume([item("1", 0)], live).keep[0]?.quantity).toBe(1);
  });

  it("o aviso reflete o que aconteceu", () => {
    expect(resumeNoticeFor(planResume([item("1", 1)], live))).toBe("ok");
    expect(resumeNoticeFor(planResume([item("1", 1), item("3", 1)], live))).toBe("partial");
    expect(resumeNoticeFor(planResume([item("3", 1)], live))).toBe("empty");
    expect(resumeNoticeText("expired")?.text).toMatch(/venceu/);
    expect(resumeNoticeText("lixo")).toBeNull();
  });
});
