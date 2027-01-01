import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * JON-222 visual 5 F — "Para fazer agora" no início do painel: o que
 * aparece, o que some, leitura que falha (nunca vira zero), permissão, e a
 * prova de que cada número sai da mesma consulta da lista que o link abre.
 * No navegador, com banco real: tests/e2e/panel-tasks.spec.ts.
 */
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { PanelTasksBlock } from "@/components/painel/panel-tasks";
import { countOrders, listOrders } from "@/features/orders/data";
import { AWAITING_STORE_PAYMENT_ALERT, parseOrderAlert, READY_TO_PREPARE_ALERT } from "@/features/orders/order-alerts";
import { loadFulfillmentQueue, parseFulfillmentStage } from "@/features/fulfillment/fulfillment-data";
import { getPanelTasks } from "@/features/painel/panel-tasks";
import { panelTasksView, type PanelTasks } from "@/features/painel/panel-tasks-logic";
import { isActiveWithoutStock } from "@/features/products/out-of-stock";

const TENANT = "11111111-1111-4111-8111-111111111111";

describe("o que o bloco mostra", () => {
  const all = (count: number | null): PanelTasks["tasks"] =>
    (["paid_after_cancel", "confirm_payment", "prepare", "ship", "pickup", "out_of_stock"] as const).map((key) => ({ key, count }));

  it("loja sem nenhum pedido: o bloco não aparece (só os primeiros passos)", () => {
    expect(panelTasksView({ hasOrders: false, tasks: all(3) })).toEqual({ kind: "hidden" });
  });

  it("sem nenhuma tarefa que a função possa ver: não aparece", () => {
    expect(panelTasksView({ hasOrders: null, tasks: [] })).toEqual({ kind: "hidden" });
  });

  it("tudo zerado: uma linha só", () => {
    expect(panelTasksView({ hasOrders: true, tasks: all(0) })).toEqual({ kind: "done" });
    const html = renderToStaticMarkup(<PanelTasksBlock tasks={{ hasOrders: true, tasks: all(0) }} />);
    expect(html).toContain("Tudo em dia");
    expect(html).not.toContain("O que fazer agora");
  });

  it("só o que é maior que zero, com o pago após cancelar primeiro e em destaque", () => {
    const view = panelTasksView({
      hasOrders: true,
      tasks: [
        { key: "prepare", count: 2 },
        { key: "confirm_payment", count: 0 },
        { key: "paid_after_cancel", count: 1 },
        { key: "out_of_stock", count: 1 },
      ],
    });
    expect(view.kind).toBe("list");
    if (view.kind !== "list") return;
    expect(view.items.map((i) => [i.key, i.text, i.alert])).toEqual([
      ["paid_after_cancel", "1 pedido cancelado com pagamento recebido: devolva o valor ou combine com o cliente", true],
      ["prepare", "2 pedidos pagos para preparar", false],
      ["out_of_stock", "1 produto ativo sem estoque", false],
    ]);
    expect(view.items.map((i) => i.href)).toEqual(["/painel/pedidos?alerta=cancelado-com-pagamento", "/painel/pedidos?alerta=preparar", "/painel/produtos?filtro=sem-estoque"]);
  });

  it("leitura que falhou: diz que não carregou, nunca zero, e não some", () => {
    const view = panelTasksView({ hasOrders: true, tasks: [{ key: "confirm_payment", count: null }, { key: "prepare", count: 0 }] });
    expect(view).toEqual({
      kind: "list",
      items: [{ key: "confirm_payment", href: "/painel/pedidos?alerta=confirmar-pagamento", text: "Pagamentos para confirmar: não deu para carregar", failed: true, alert: false }],
    });
    const html = renderToStaticMarkup(<PanelTasksBlock tasks={{ hasOrders: true, tasks: [{ key: "confirm_payment", count: null }] }} />);
    expect(html).toContain("não deu para carregar");
    expect(html).not.toMatch(/>0 /);
  });
});

describe("filtros das listas", () => {
  it("alerta e etapa aceitam só valores conhecidos", () => {
    expect(parseOrderAlert("confirmar-pagamento")).toBe("confirmar-pagamento");
    expect(parseOrderAlert("cancelado-com-pagamento")).toBe("cancelado-com-pagamento");
    expect(parseOrderAlert("outro")).toBeUndefined();
    expect(parseFulfillmentStage("despachar")).toBe("despachar");
    expect(parseFulfillmentStage("retirada")).toBe("retirada");
    expect(parseFulfillmentStage("toString")).toBeUndefined();
    expect(parseFulfillmentStage(undefined)).toBeUndefined();
  });

  it("sem estoque: ativo, com estoque controlado e soma zerada", () => {
    expect(isActiveWithoutStock({ status: "active", inventory: [{ stock_quantity: 0 }, { stock_quantity: 0 }] })).toBe(true);
    expect(isActiveWithoutStock({ status: "active", inventory: [{ stock_quantity: 0 }, { stock_quantity: 2 }] })).toBe(false);
    expect(isActiveWithoutStock({ status: "inactive", inventory: [{ stock_quantity: 0 }] })).toBe(false);
    // Sem linha de estoque = estoque não controlado, nunca "sem estoque".
    expect(isActiveWithoutStock({ status: "active", inventory: [] })).toBe(false);
  });
});

/** Cadeia que registra as chamadas de filtro e devolve um resultado por tabela/RPC. */
function fakeClient(results: { orders?: { count?: number | null; error?: unknown }; permissions?: Record<string, boolean | "error">; queue?: unknown; packages?: unknown; products?: unknown }) {
  const calls: Array<{ table: string; method: string; args: unknown[] }> = [];
  const chain = (table: string, result: () => unknown) => {
    const c: Record<string, unknown> = {};
    for (const method of ["select", "eq", "neq", "in", "gte", "or", "order", "range"]) {
      c[method] = (...args: unknown[]) => {
        calls.push({ table, method, args });
        return c;
      };
    }
    c.then = (resolve: (v: unknown) => void, reject?: (e: unknown) => void) => Promise.resolve(result()).then(resolve, reject);
    return c;
  };
  const from = vi.fn((table: string) =>
    chain(table, () => {
      if (table === "orders") return { data: [], count: results.orders?.count ?? 0, error: results.orders?.error ?? null };
      if (table === "fulfillment_packages") return results.packages ?? { data: [], error: null };
      if (table === "products") return results.products ?? { data: [], error: null };
      return { data: null, error: null };
    }),
  );
  const rpc = vi.fn(async (name: string, args: { p_permission_key?: string }) => {
    if (name === "has_permission") {
      const value = results.permissions?.[args.p_permission_key ?? ""] ?? true;
      return value === "error" ? { data: null, error: { message: "boom" } } : { data: value, error: null };
    }
    if (name === "fulfillment_queue") return results.queue ?? { data: [], error: null };
    return { data: null, error: null };
  });
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ from, rpc } as never);
  return { calls, from, rpc };
}

describe("número do painel = total da lista", () => {
  afterEach(() => vi.mocked(createSupabaseServerClient).mockReset());

  const filtersOf = (calls: ReturnType<typeof fakeClient>["calls"]) =>
    calls.filter((c) => c.table === "orders" && ["eq", "neq", "in"].includes(c.method)).map((c) => [c.method, ...c.args]);

  it.each([
    ["pagamentos para confirmar", { alert: AWAITING_STORE_PAYMENT_ALERT }],
    ["pagos para preparar", { alert: READY_TO_PREPARE_ALERT }],
  ])("%s: a contagem passa pelos mesmos filtros da lista, sempre escopados à loja", async (_label, opts) => {
    const list = fakeClient({});
    await listOrders(TENANT, opts);
    const count = fakeClient({ orders: { count: 4 } });
    await expect(countOrders(TENANT, opts)).resolves.toBe(4);
    expect(filtersOf(count.calls)).toEqual(filtersOf(list.calls));
    expect(filtersOf(count.calls)[0]).toEqual(["eq", "tenant_id", TENANT]);
  });

  it("pagamento para confirmar: EXTERNAL e não cancelado", async () => {
    const list = fakeClient({});
    await listOrders(TENANT, { alert: AWAITING_STORE_PAYMENT_ALERT });
    expect(filtersOf(list.calls)).toEqual([
      ["eq", "tenant_id", TENANT],
      ["eq", "payment_status", "EXTERNAL"],
      ["neq", "status", "CANCELLED"],
    ]);
  });

  it("pago para preparar: PAID com pagamento APPROVED (reembolsado segue PAID e fica de fora)", async () => {
    const list = fakeClient({});
    await listOrders(TENANT, { alert: READY_TO_PREPARE_ALERT });
    expect(filtersOf(list.calls)).toEqual([
      ["eq", "tenant_id", TENANT],
      ["eq", "status", "PAID"],
      ["eq", "payment_status", "APPROVED"],
    ]);
    expect(parseOrderAlert("preparar")).toBe(READY_TO_PREPARE_ALERT);
  });

  it("lista que não carregou: falha, não \"nenhum pedido\" (o link do painel não leva a uma lista vazia falsa)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fakeClient({ orders: { count: null, error: { message: "boom" } } });
    await expect(listOrders(TENANT, { alert: READY_TO_PREPARE_ALERT })).resolves.toMatchObject({ failed: true, orders: [], total: 0 });
    expect(log).toHaveBeenCalledWith("[listOrders] failed", { tenantId: TENANT, error: "boom" });
    log.mockRestore();
  });

  it("etapa da expedição: só pedidos da fila com volume naquela etapa", async () => {
    fakeClient({
      queue: { data: [{ fulfillment_id: "f1" }, { fulfillment_id: "f2" }, { fulfillment_id: null }], error: null },
      packages: { data: [{ fulfillment_id: "f2" }, { fulfillment_id: "f2" }, { fulfillment_id: "f9" }], error: null },
    });
    const result = await loadFulfillmentQueue(TENANT, "despachar");
    expect(result).toEqual({ status: "ok", entries: [{ fulfillment_id: "f2" }] });
  });

  it("fila que não carregou: erro, não lista vazia", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fakeClient({ queue: { data: null, error: { code: "42501" } } });
    await expect(loadFulfillmentQueue(TENANT, "retirada")).resolves.toEqual({ status: "error" });
    log.mockRestore();
  });
});

describe("getPanelTasks", () => {
  afterEach(() => vi.mocked(createSupabaseServerClient).mockReset());

  it("sem permissão de pedidos: as tarefas de pedidos não aparecem", async () => {
    fakeClient({ permissions: { "orders.view": false, "fulfillment.operate": false } });
    const result = await getPanelTasks(TENANT, true);
    expect(result.hasOrders).toBeNull();
    expect(result.tasks.map((t) => t.key)).toEqual(["out_of_stock"]);
  });

  it("sem a permissão, a consulta nem é feita (evita o 42501 e o erro no log); com ela ou sem conseguir ler, é feita", async () => {
    const asked = (client: ReturnType<typeof fakeClient>) => ({
      outOfStock: client.rpc.mock.calls.some(([name]) => name === "count_active_products_without_stock"),
      queue: client.rpc.mock.calls.some(([name]) => name === "fulfillment_queue"),
      orders: client.from.mock.calls.some(([table]) => table === "orders"),
    });

    const denied = fakeClient({ permissions: { "products.view": false, "fulfillment.operate": false, "orders.view": false } });
    const none = await getPanelTasks(TENANT, true);
    expect(asked(denied)).toEqual({ outOfStock: false, queue: false, orders: false });
    expect(none.tasks).toEqual([]);
    expect(none.activeWithoutStock).toBeNull();

    const allowed = fakeClient({ orders: { count: 2 } });
    await getPanelTasks(TENANT, true);
    expect(asked(allowed)).toEqual({ outOfStock: true, queue: true, orders: true });

    const unreadable = fakeClient({ permissions: { "products.view": "error" } });
    await getPanelTasks(TENANT, true);
    expect(asked(unreadable).outOfStock).toBe(true);
  });

  it("uma leitura falhando: só aquela tarefa diz que não carregou", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fakeClient({
      orders: { count: 3 },
      products: { data: null, error: { code: "57014" } },
    });
    const result = await getPanelTasks(TENANT, true);
    expect(result.hasOrders).toBe(true);
    expect(result.tasks.find((t) => t.key === "out_of_stock")).toEqual({ key: "out_of_stock", count: null });
    expect(result.tasks.find((t) => t.key === "prepare")).toEqual({ key: "prepare", count: 3 });
    log.mockRestore();
  });

  it("permissão que não deu para ler: a tarefa aparece como não carregada, não some", async () => {
    fakeClient({ permissions: { "products.view": "error" } });
    const result = await getPanelTasks(TENANT, true);
    expect(result.tasks.find((t) => t.key === "out_of_stock")).toEqual({ key: "out_of_stock", count: null });
  });

  it("loja sem pedido: hasOrders false (o bloco some)", async () => {
    fakeClient({ orders: { count: 0 } });
    const result = await getPanelTasks(TENANT, true);
    expect(result.hasOrders).toBe(false);
    expect(panelTasksView(result)).toEqual({ kind: "hidden" });
  });

  it("loja que não está ativa: a expedição não é oferecida", async () => {
    fakeClient({ orders: { count: 1 } });
    const result = await getPanelTasks(TENANT, false);
    expect(result.tasks.map((t) => t.key)).not.toContain("ship");
    expect(result.tasks.map((t) => t.key)).not.toContain("pickup");
  });
});
