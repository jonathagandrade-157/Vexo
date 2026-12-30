import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * JON-247 — fila única de divergências de saldo no início do painel: ordem de
 * urgência, filtro por canal, texto de cada linha, e o que a tela mostra para
 * quem só pode ver (sem botão) e quando a leitura falha. No navegador, com
 * banco real: tests/e2e/home-now.spec.ts.
 */
vi.mock("@/features/sales-channels/stock-actions", () => ({ resolveStockDivergenceAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { HomeStockQueue, HomeStockQueueError } from "@/components/painel/home-stock-queue";
import {
  countByChannel,
  describeStockLine,
  filterStockQueue,
  parseQueueChannel,
  sortStockQueue,
  STOCK_QUEUE_LIMIT,
  urgencyTier,
  type StockQueueLine,
} from "@/features/painel/stock-queue-logic";
import type { StockDivergenceView } from "@/features/sales-channels/stock-data";
import type { SalesChannel } from "@/lib/sales-channels/types";

function item(over: Partial<StockDivergenceView> = {}): StockDivergenceView {
  return {
    externalItemId: "MLB1",
    externalVariationId: "",
    title: null,
    variationLabel: null,
    productName: "Camiseta",
    vexoQuantity: 10,
    channelQuantity: 10,
    channelReadAt: "2026-12-30T12:00:00Z",
    publishStatus: null,
    confirmedQuantity: null,
    confirmedAt: null,
    lastErrorCode: null,
    ...over,
  };
}
const line = (channel: SalesChannel, over: Partial<StockDivergenceView>, id = over.externalItemId ?? "x"): StockQueueLine => ({
  key: `${channel}|${id}`,
  channel,
  connectionId: `conn-${channel}`,
  item: item({ externalItemId: id, ...over }),
});

describe("urgência", () => {
  it("canal com MAIS do que há vem antes de envio parado, que vem antes de canal com menos, que vem antes de sem leitura", () => {
    expect(urgencyTier(item({ vexoQuantity: 3, channelQuantity: 8 }))).toBe(0);
    expect(urgencyTier(item({ vexoQuantity: 3, channelQuantity: 3, publishStatus: "failed" }))).toBe(1);
    expect(urgencyTier(item({ vexoQuantity: 3, channelQuantity: 1 }))).toBe(2);
    expect(urgencyTier(item({ vexoQuantity: 3, channelQuantity: null }))).toBe(3);
  });

  it("saldo negativo conta como zero (o canal nunca recebe negativo)", () => {
    expect(urgencyTier(item({ vexoQuantity: -2, channelQuantity: 1 }))).toBe(0);
  });

  it("ordena por urgência, depois pela maior diferença, depois pelo nome; é estável entre cargas", () => {
    const lines = [
      line("shopee", { productName: "B", vexoQuantity: 5, channelQuantity: 4 }, "a"),
      line("mercadolivre", { productName: "C", vexoQuantity: 5, channelQuantity: 9 }, "b"),
      line("tiktokshop", { productName: "A", vexoQuantity: 5, channelQuantity: 50 }, "c"),
      line("shopee", { productName: "D", vexoQuantity: 5, channelQuantity: 5, publishStatus: "blocked" }, "d"),
      line("mercadolivre", { productName: "E", vexoQuantity: 5, channelQuantity: null }, "e"),
    ];
    const sorted = sortStockQueue(lines).map((l) => l.item.externalItemId);
    expect(sorted).toEqual(["c", "b", "d", "a", "e"]);
    expect(sortStockQueue([...lines].reverse()).map((l) => l.item.externalItemId)).toEqual(sorted);
  });
});

describe("filtro por canal", () => {
  const lines = [line("shopee", {}, "1"), line("shopee", {}, "2"), line("mercadolivre", {}, "3")];

  it("lê só canais conhecidos; o resto é 'todos'", () => {
    expect(parseQueueChannel("shopee")).toBe("shopee");
    expect(parseQueueChannel(["tiktokshop", "shopee"])).toBe("tiktokshop");
    expect(parseQueueChannel("amazon")).toBeNull();
    expect(parseQueueChannel(undefined)).toBeNull();
  });

  it("filtra e conta por canal", () => {
    expect(filterStockQueue(lines, "shopee")).toHaveLength(2);
    expect(filterStockQueue(lines, null)).toHaveLength(3);
    expect(countByChannel(lines)).toEqual({ mercadolivre: 1, shopee: 2, tiktokshop: 0 });
  });
});

describe("texto de cada linha", () => {
  it("diz o que está diferente e por que importa, com os números", () => {
    expect(describeStockLine("shopee", item({ vexoQuantity: 12, channelQuantity: 99 }))).toBe("O Shopee mostra 99 e você tem 12: pode vender o que não tem.");
    expect(describeStockLine("mercadolivre", item({ vexoQuantity: 7, channelQuantity: 0 }))).toBe("O Mercado Livre mostra 0 e você tem 7: está deixando de vender.");
    expect(describeStockLine("tiktokshop", item({ vexoQuantity: 4, channelQuantity: 4, publishStatus: "failed" }))).toBe("O envio do saldo 4 para o TikTok Shop falhou.");
    expect(describeStockLine("tiktokshop", item({ vexoQuantity: 4, channelQuantity: 4, publishStatus: "blocked" }))).toBe("O TikTok Shop recusou o envio do saldo 4.");
    expect(describeStockLine("shopee", item({ vexoQuantity: 4, channelQuantity: null }))).toContain("ainda não foi lido");
  });
});

describe("o que a tela mostra", () => {
  const lines = sortStockQueue([line("shopee", { productName: "Boné", vexoQuantity: 12, channelQuantity: 99 }, "a"), line("mercadolivre", { productName: "Mochila", vexoQuantity: 7, channelQuantity: 0 }, "b")]);

  it("quem gerencia vê as duas decisões em cada linha; produto, canal, os dois saldos e a última leitura", () => {
    const html = renderToStaticMarkup(<HomeStockQueue channel={null} queue={{ status: "ok", canManage: true, lines }} />);
    expect(html).toContain("Saldo diferente entre canais");
    expect(html).toContain("Boné");
    expect(html).toContain("Mochila");
    expect(html).toContain("nunca muda o seu saldo sozinho");
    expect(html.match(/data-testid="stock-divergence-actions"/g)).toHaveLength(2);
    expect(html).toContain("Reenviar saldo da Only Seller");
    expect(html).toContain("Usar 99");
    expect(html).toContain("Usar 0");
    expect(html).toContain("30/12/2026");
    expect(html).not.toContain("home-stock-readonly");
  });

  it("quem só vê lê a linha e o aviso, sem nenhum botão de ação", () => {
    const html = renderToStaticMarkup(<HomeStockQueue channel={null} queue={{ status: "ok", canManage: false, lines }} />);
    expect(html).toContain("Boné");
    expect(html).not.toContain("stock-divergence-actions");
    expect(html).not.toContain("Reenviar");
    expect(html).toContain("home-stock-readonly");
  });

  it("mostra no máximo oito linhas e leva às outras em Canais de venda", () => {
    const many = Array.from({ length: STOCK_QUEUE_LIMIT + 3 }, (_, i) => line("shopee", { productName: `P${i}`, vexoQuantity: 1, channelQuantity: 2 + i }, `i${i}`));
    const html = renderToStaticMarkup(<HomeStockQueue channel={null} queue={{ status: "ok", canManage: true, lines: sortStockQueue(many) }} />);
    expect(html.match(/data-testid="home-stock-line"/g)).toHaveLength(STOCK_QUEUE_LIMIT);
    expect(html).toContain("Ver todas as 11 em Canais de venda");
  });

  it("filtro de um canal sem linhas diz isso, e o filtro de canais só aparece com mais de um canal divergente", () => {
    const one = renderToStaticMarkup(<HomeStockQueue channel="shopee" queue={{ status: "ok", canManage: true, lines: [line("mercadolivre", { channelQuantity: 1 }, "z")] }} />);
    expect(one).toContain("Nenhuma divergência neste canal.");
    expect(one).not.toContain("home-stock-filter\"");
    const two = renderToStaticMarkup(<HomeStockQueue channel="shopee" queue={{ status: "ok", canManage: true, lines }} />);
    expect(two).toContain("home-stock-filter-shopee");
    expect(two).toContain('aria-current="true"');
  });

  it("envio falho mostra o motivo; leitura que falhou diz o que fazer e nunca 'nenhuma divergência'", () => {
    const failed = renderToStaticMarkup(
      <HomeStockQueue channel={null} queue={{ status: "ok", canManage: true, lines: [line("shopee", { vexoQuantity: 3, channelQuantity: 3, publishStatus: "failed", lastErrorCode: "rate_limited" }, "f")] }} />,
    );
    expect(failed).toContain("home-stock-failure");
    const error = renderToStaticMarkup(<HomeStockQueueError />);
    expect(error).toContain("Não deu para conferir o saldo dos canais agora");
    expect(error).toContain("Tentar de novo");
    expect(error).not.toContain("Nenhuma divergência");
  });
});
