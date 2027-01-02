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
import { countOrders, listOrders } from "@/features/orders/data";
import {
  cancelledAt,
  isPaidAfterCancel,
  PAID_AFTER_CANCEL_ALERT,
  PAID_AFTER_CANCEL_BADGE,
  PAID_AFTER_CANCEL_FILTER_LABEL,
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
    expect(copy.action).toMatch(/devolva o valor ao cliente, ou combine com ele/);
    expect(copy.clears).toMatch(/reembolso/);
    expect(paidAfterCancelCopy("unknown", false).action).not.toMatch(/provedor/);
    // Pagamento externo não tem estorno no VEXO (constraint: EXTERNAL ou APPROVED): o texto não promete que o aviso some.
    expect(paidAfterCancelCopy("unknown", false).clears).toMatch(/ainda não registra a devolução/);
  });

  // JON-222 rev4b: cada caso diz só o que o banco faz (ver o cabeçalho de features/orders/paid-after-cancel.ts).
  it("pago depois de cancelar: estoque reservado voltou; financeiro conforme o título real", () => {
    const received = paidAfterCancelCopy("after_cancel", true, "received").facts;
    expect(received).toBe(
      "O pagamento foi aprovado depois que o pedido foi cancelado. O pedido continua cancelado e não foi reaberto. " +
        "As unidades que o pedido reservou voltaram ao estoque no cancelamento. No financeiro, o valor está registrado como recebido.",
    );
    expect(paidAfterCancelCopy("after_cancel", true, "not_received").facts).toMatch(/não está registrado como recebido\.$/);
  });

  it("pago antes de cancelar: diz que já estava pago e que o valor está no financeiro", () => {
    const facts = paidAfterCancelCopy("before_cancel", true, "received").facts;
    expect(facts).toMatch(/^O pedido já estava pago quando foi cancelado\./);
    expect(facts).toContain("voltaram ao estoque no cancelamento");
    expect(facts).toContain("está registrado como recebido");
    expect(facts).not.toMatch(/não entrou no financeiro|estoque não foi baixado/);
    expect(paidAfterCancelCopy("before_cancel", true, "received").clears).toMatch(/registra o estorno no financeiro/);
  });

  it("sem saber a ordem: só pagamento aprovado e pedido cancelado", () => {
    for (const finance of ["received", "not_received", null] as const) {
      expect(paidAfterCancelCopy("unknown", true, finance).facts).toBe("O pagamento está aprovado e o pedido está cancelado.");
    }
  });

  it("sem acesso ao financeiro, o texto não fala do financeiro", () => {
    expect(paidAfterCancelCopy("before_cancel", true, null).facts).not.toMatch(/financeiro/);
  });

  it("marcação e filtro valem para os dois caminhos", () => {
    expect(PAID_AFTER_CANCEL_BADGE).toBe("Cancelado com pagamento");
    expect(PAID_AFTER_CANCEL_FILTER_LABEL).toBe("Só cancelados com pagamento");
    expect(PAID_AFTER_CANCEL_ALERT).toBe("cancelado-com-pagamento");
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
  for (const method of ["select", "eq", "neq", "in", "gte", "or", "order", "range"]) {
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
    await expect(countOrders(TENANT, { alert: PAID_AFTER_CANCEL_ALERT })).resolves.toBe(2);
    const countEq = eqCalls(count.calls);

    const expected = [
      ["tenant_id", TENANT],
      ["status", "CANCELLED"],
      ["payment_status", "APPROVED"],
    ];
    expect(listEq).toEqual(expected);
    expect(countEq).toEqual(expected);
    const [, listColumns] = list.calls.find((c) => c[0] === "select")!;
    expect(count.calls.find((c) => c[0] === "select")).toEqual(["select", listColumns, { count: "exact", head: true }]);
  });

  it("sem o filtro, a lista não restringe por pagamento; valor desconhecido é ignorado", async () => {
    for (const alert of [undefined, "outro"]) {
      const list = recordingClient({ data: [], count: 0 });
      await listOrders(TENANT, { alert });
      expect(eqCalls(list.calls)).toEqual([["tenant_id", TENANT]]);
    }
  });

  it("erro de leitura na contagem: registra o erro e devolve null (o painel diz que não carregou, nunca zero)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    recordingClient({ count: null, error: { message: "permission denied" } });
    await expect(countOrders(TENANT, { alert: PAID_AFTER_CANCEL_ALERT })).resolves.toBeNull();
    expect(log).toHaveBeenCalledWith("[countOrders] failed", { tenantId: TENANT, error: "permission denied" });
    log.mockRestore();
  });
});
