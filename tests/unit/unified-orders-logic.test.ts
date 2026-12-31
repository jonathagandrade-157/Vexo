import { describe, expect, it } from "vitest";

import {
  canOpenOrders,
  describeProfit,
  firstAvailableScope,
  mergeOrderRows,
  resolveOrderScope,
  rowsNeededPerSource,
  sourcesForScope,
  visibleScopes,
  type UnifiedOrderRow,
} from "@/features/orders/unified-orders-logic";

function row(key: string, orderedAt: string): UnifiedOrderRow {
  return {
    key,
    kind: "site",
    id: key,
    reference: key,
    channel: "site",
    customer: "x",
    total: 1,
    currency: null,
    orderedAt,
    statusLabel: "Pago",
    statusTone: "brand",
    href: "/painel/pedidos/" + key,
    source: { type: "site_order", id: key },
  };
}

describe("pedidos unificados (JON-266 F)", () => {
  it("o canal explícito vence; link antigo com filtro do site abre a aba Site; sem nada, Todos", () => {
    expect(resolveOrderScope("marketplaces", false)).toBe("marketplaces");
    expect(resolveOrderScope("balcao", true)).toBe("balcao");
    expect(resolveOrderScope(undefined, true)).toBe("site");
    expect(resolveOrderScope("lixo", false)).toBe("todos");
    expect(resolveOrderScope(undefined, false)).toBe("todos");
  });

  it("junta as fontes por data, desempata pela chave e pagina sobre a lista misturada", () => {
    const a = [row("a1", "2026-12-31T10:00:00Z"), row("a2", "2026-12-29T10:00:00Z")];
    const b = [row("b1", "2026-12-30T10:00:00Z"), row("b2", "2026-12-30T10:00:00Z")];
    expect(mergeOrderRows([a, b], 1, 3).map((r) => r.key)).toEqual(["a1", "b1", "b2"]);
    expect(mergeOrderRows([b, a], 1, 3).map((r) => r.key)).toEqual(["a1", "b1", "b2"]);
    expect(mergeOrderRows([a, b], 2, 3).map((r) => r.key)).toEqual(["a2"]);
    expect(mergeOrderRows([a, b], 3, 3)).toEqual([]);
  });

  it("cada fonte busca page × pageSize linhas, com teto", () => {
    expect(rowsNeededPerSource(1, 20)).toBe(20);
    expect(rowsNeededPerSource(3, 20)).toBe(60);
    expect(rowsNeededPerSource(999, 20)).toBe(500);
    expect(rowsNeededPerSource(0, 20)).toBe(20);
  });

  it("as abas só consultam as fontes que o usuário pode ver", () => {
    const onlyMarket = { site: false, balcao: false, marketplaces: true };
    expect(sourcesForScope("todos", onlyMarket)).toEqual(onlyMarket);
    expect(sourcesForScope("site", onlyMarket)).toEqual({ site: false, balcao: false, marketplaces: false });
    const all = { site: true, balcao: true, marketplaces: true };
    expect(sourcesForScope("balcao", all)).toEqual({ site: false, balcao: true, marketplaces: false });
    expect(canOpenOrders({ site: false, balcao: false, marketplaces: false })).toBe(false);
    expect(canOpenOrders(onlyMarket)).toBe(true);
    expect(firstAvailableScope(onlyMarket)).toBe("marketplaces");
    expect(firstAvailableScope(all)).toBe("todos");
    // Operador: site + balcão, sem marketplaces → a lista misturada dos dois.
    expect(firstAvailableScope({ site: true, balcao: true, marketplaces: false })).toBe("todos");
    expect(firstAvailableScope({ site: false, balcao: true, marketplaces: false })).toBe("balcao");
    expect(visibleScopes(onlyMarket)).toEqual(["marketplaces"]);
    expect(visibleScopes(all)).toEqual(["todos", "site", "balcao", "marketplaces"]);
  });

  it("'Sobrou' mostra o número do banco, ou o motivo; nunca um zero no lugar", () => {
    const fmt = (c: number) => `R$ ${(c / 100).toFixed(2)}`;
    expect(describeProfit({ kind: "value", cents: 1234 }, fmt)).toEqual({ text: "R$ 12.34", tone: "positive" });
    expect(describeProfit({ kind: "value", cents: -500 }, fmt).tone).toBe("negative");
    expect(describeProfit({ kind: "value", cents: 0 }, fmt).text).toBe("R$ 0.00");
    expect(describeProfit({ kind: "incomplete" }, fmt).text).toBe("Falta custo");
    expect(describeProfit({ kind: "pending" }, fmt).text).toBe("A calcular");
    expect(describeProfit({ kind: "error" }, fmt).tone).toBe("muted");
  });
});
