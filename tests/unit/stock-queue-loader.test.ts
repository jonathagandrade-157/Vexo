import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * JON-270 (parte B) — a leitura que falha, sem tocar em objeto global do banco.
 *
 * O e2e `home-now.spec.ts` simulava isso renomeando a função `sales_channel_stock_reconciliation` no banco (DDL global:
 * aparece para qualquer teste e o PostgREST demora a enxergá-la de volta). A função não tem como falhar por dado de uma
 * loja, então a falha é injetada aqui, no cliente da sessão. A tela de erro e o botão "Tentar de novo" são cobertos em
 * `stock-queue-logic.test.tsx`; o caminho feliz, no navegador, em `tests/e2e/home-now.spec.ts`.
 */
type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const state = vi.hoisted(() => ({ rpc: null as unknown as Rpc, connections: null as unknown as () => Promise<unknown[]> }));

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ rpc: (fn: string, args: Record<string, unknown>) => state.rpc(fn, args) }) }));
vi.mock("@/features/sales-channels/data", () => ({ listSalesChannelConnections: () => state.connections() }));

import { loadStockQueue } from "@/features/painel/stock-queue";

const TENANT = "00000000-0000-4000-8000-000000000001";
const conn = (id: string, channel: string, status = "connected") => ({ id, channel, status });
const row = (item: string, vexo: number, channel: number) => ({
  external_item_id: item,
  external_variation_id: "",
  product_name: `Produto ${item}`,
  vexo_quantity: vexo,
  channel_quantity: channel,
});
const ok = (data: unknown) => ({ data, error: null });
const fail = { data: null, error: { message: "boom" } };

function withReconciliation(byConnection: Record<string, unknown>, perms: { view: boolean | "error"; manage?: boolean } = { view: true, manage: true }) {
  state.rpc = async (fn, args) => {
    if (fn === "has_permission") {
      const value = args.p_permission_key === "sales_channels.view" ? perms.view : (perms.manage ?? false);
      return value === "error" ? fail : ok(value);
    }
    if (fn === "sales_channel_stock_reconciliation") return byConnection[String(args.p_connection_id)] as { data: unknown; error: null };
    throw new Error(`rpc inesperado: ${fn}`);
  };
}

beforeEach(() => {
  state.connections = async () => [conn("c1", "mercadolivre"), conn("c2", "shopee")];
});

describe("fila de saldo do início: leitura que falha nunca vira 'nenhuma divergência'", () => {
  it("uma conexão falha, a outra lê: o resultado é erro, nunca 'ok' sem linhas", async () => {
    withReconciliation({ c1: ok([row("A", 5, 3)]), c2: fail });
    expect(await loadStockQueue(TENANT)).toEqual({ status: "error" });
  });

  it("todas falham: erro", async () => {
    withReconciliation({ c1: fail, c2: fail });
    expect(await loadStockQueue(TENANT)).toEqual({ status: "error" });
  });

  it("não conseguir ler a permissão ou as conexões também é erro, não bloco escondido", async () => {
    withReconciliation({}, { view: "error" });
    expect(await loadStockQueue(TENANT)).toEqual({ status: "error" });
    withReconciliation({ c1: ok([]), c2: ok([]) });
    state.connections = async () => {
      throw new Error("db fora");
    };
    expect(await loadStockQueue(TENANT)).toEqual({ status: "error" });
  });

  it("depois que a leitura volta (mesma chamada de novo), a fila aparece com as linhas", async () => {
    withReconciliation({ c1: fail, c2: ok([row("B", 0, 4)]) });
    expect(await loadStockQueue(TENANT)).toEqual({ status: "error" });
    withReconciliation({ c1: ok([row("A", 5, 3)]), c2: ok([row("B", 0, 4)]) });
    const queue = await loadStockQueue(TENANT);
    expect(queue.status).toBe("ok");
    if (queue.status === "ok") {
      expect(queue.lines).toHaveLength(2);
      expect(queue.canManage).toBe(true);
    }
  });

  it("lida e sem divergência: 'ok' com zero linhas, só quando TODAS as leituras deram certo", async () => {
    withReconciliation({ c1: ok([]), c2: ok([]) });
    expect(await loadStockQueue(TENANT)).toMatchObject({ status: "ok", lines: [] });
  });

  it("sem permissão para ver os canais: o bloco não existe; sem conexão ligada, também não", async () => {
    withReconciliation({ c1: ok([row("A", 1, 2)]), c2: ok([]) }, { view: false });
    expect(await loadStockQueue(TENANT)).toEqual({ status: "hidden" });
    withReconciliation({});
    state.connections = async () => [conn("c1", "shopee", "disconnected")];
    expect(await loadStockQueue(TENANT)).toEqual({ status: "hidden" });
  });
});
