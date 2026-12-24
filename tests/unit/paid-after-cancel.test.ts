import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * JON-222 rev4 — pagamento recebido em pedido cancelado: regra, ordem entre
 * aprovação e cancelamento, textos, e a prova de que o filtro da lista e o
 * card do painel montam exatamente a mesma condição. O comportamento no
 * banco real (webhook, repetição, reembolso, isolamento) está em
 * tests/integration/paid-after-cancel.test.ts.
 */
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { countPaidAfterCancelOrders, listOrders } from "@/features/orders/data";
import {
  cancelledAt,
  isPaidAfterCancel,
  PAID_AFTER_CANCEL_ALERT,
  PAID_AFTER_CANCEL_HREF,
  paidAfterCancelCopy,
  paidAfterCancelSummary,
  paidAfterCancelTiming,
} from "@/features/orders/paid-after-cancel";

const TENANT = "11111111-1111-1111-1111-111111111111";
const cancelEntry = (at: string) => ({ action: "ORDER_STATUS_CHANGED", after: { status: "CANCELLED" }, created_at: at });

describe("regra do aviso", () => {
  it("só cancelado com pagamento aprovado", () => {
    expect(isPaidAfterCancel({ status: "CANCELLED", payment_status: "APPROVED" })).toBe(true);
    expect(isPaidAfterCancel({ status: "CANCELLED", payment_status: "REFUNDED" })).toBe(false);
    expect(isPaidAfterCancel({ status: "CANCELLED", payment_status: "REJECTED" })).toBe(false);
    expect(isPaidAfterCancel({ status: "CANCELLED", payment_status: "PENDING" })).toBe(false);
    expect(isPaidAfterCancel({ status: "PAID", payment_status: "APPROVED" })).toBe(false);
    expect(isPaidAfterCancel({ status: "DELIVERED", payment_status: "APPROVED" })).toBe(false);
  });

  it("o link do card abre a lista com o filtro", () => {
    expect(PAID_AFTER_CANCEL_HREF).toBe(`/painel/pedidos?alerta=${PAID_AFTER_CANCEL_ALERT}`);
  });
});

describe("ordem entre aprovação e cancelamento", () => {
  it("usa o último cancelamento do histórico", () => {
    const history = [
      { action: "ORDER_CREATED", after: { status: "PENDING" }, created_at: "2026-12-24T10:00:00Z" },
      cancelEntry("2026-12-24T10:05:00Z"),
    ];
    expect(cancelledAt(history)).toBe("2026-12-24T10:05:00Z");
    expect(cancelledAt([{ action: "ORDER_CREATED", after: null, created_at: "2026-12-24T10:00:00Z" }])).toBeNull();
  });

  it("aprovado depois do cancelamento, antes, ou sem dados", () => {
    const history = [cancelEntry("2026-12-24T10:05:00Z")];
    expect(paidAfterCancelTiming(history, "2026-12-24T10:06:00Z")).toBe("after_cancel");
    expect(paidAfterCancelTiming(history, "2026-12-24T10:01:00Z")).toBe("before_cancel");
    expect(paidAfterCancelTiming(history, null)).toBe("unknown");
    expect(paidAfterCancelTiming([], "2026-12-24T10:06:00Z")).toBe("unknown");
  });
});

describe("textos", () => {
  it("título conforme a ordem; texto diz o que fazer e quando o aviso some", () => {
    expect(paidAfterCancelCopy("after_cancel", true).title).toBe("Pagamento recebido depois do cancelamento");
    expect(paidAfterCancelCopy("before_cancel", true).title).toBe("Pedido cancelado com pagamento recebido");
    expect(paidAfterCancelCopy("unknown", true).title).toBe("Pagamento recebido em pedido cancelado");
    const copy = paidAfterCancelCopy("after_cancel", true);
    expect(copy.facts).toMatch(/não foi reaberto.*estoque não foi baixado.*não entrou no financeiro/);
    expect(copy.action).toMatch(/devolva o valor ao cliente, ou combine com ele/);
    expect(copy.clears).toMatch(/reembolso/);
    expect(paidAfterCancelCopy("unknown", false).action).not.toMatch(/provedor/);
    // Pagamento externo não tem estorno no VEXO (constraint: EXTERNAL ou APPROVED): o texto não promete que o aviso some.
    expect(paidAfterCancelCopy("unknown", false).clears).toMatch(/ainda não registra a devolução/);
  });

  it("resumo no singular e no plural", () => {
    expect(paidAfterCancelSummary(1)).toBe("1 pedido cancelado com pagamento recebido");
    expect(paidAfterCancelSummary(3)).toBe("3 pedidos cancelados com pagamento recebido");
  });
});

/** Cadeia que registra todas as chamadas de filtro. */
function recordingClient(result: { data?: unknown; count?: number | null; error?: unknown }) {
  const calls: unknown[][] = [];
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "gte", "or", "order", "range"]) {
    chain[method] = (...args: unknown[]) => {
      calls.push([method, ...args]);
      return chain;
    };
  }
  chain.then = (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
    Promise.resolve({ data: result.data ?? null, count: result.count ?? null, error: result.error ?? null }).then(resolve, reject);
  const from = vi.fn(() => chain);
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ from } as never);
  return { calls, from };
}

const eqCalls = (calls: unknown[][]) => calls.filter((c) => c[0] === "eq").map((c) => c.slice(1));

describe("lista filtrada e card do painel usam a mesma condição", () => {
  afterEach(() => vi.mocked(createSupabaseServerClient).mockReset());

  it("mesmos filtros nas duas consultas, sempre escopadas à loja", async () => {
    const list = recordingClient({ data: [], count: 0 });
    await listOrders(TENANT, { alert: PAID_AFTER_CANCEL_ALERT });
    const listEq = eqCalls(list.calls);

    const count = recordingClient({ count: 2 });
    await expect(countPaidAfterCancelOrders(TENANT)).resolves.toBe(2);
    const countEq = eqCalls(count.calls);

    const expected = [
      ["tenant_id", TENANT],
      ["status", "CANCELLED"],
      ["payment_status", "APPROVED"],
    ];
    expect(listEq).toEqual(expected);
    expect(countEq).toEqual(expected);
    expect(count.calls.find((c) => c[0] === "select")).toEqual(["select", "id", { count: "exact", head: true }]);
  });

  it("sem o filtro, a lista não restringe por pagamento; valor desconhecido é ignorado", async () => {
    for (const alert of [undefined, "outro"]) {
      const list = recordingClient({ data: [], count: 0 });
      await listOrders(TENANT, { alert });
      expect(eqCalls(list.calls)).toEqual([["tenant_id", TENANT]]);
    }
  });

  it("erro de leitura na contagem vira 0 (o card não aparece)", async () => {
    recordingClient({ count: null, error: { message: "permission denied" } });
    await expect(countPaidAfterCancelOrders(TENANT)).resolves.toBe(0);
  });
});
