import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/sales-channels/repository", () => ({
  claimStockPublications: vi.fn(),
  finishStockPublication: vi.fn(),
  getConnectionById: vi.fn(),
}));
vi.mock("@/lib/sales-channels/mercadolivre/service", () => ({ mercadoLivreAccessTokenProvider: vi.fn() }));
vi.mock("@/lib/sales-channels/shopee/service", () => ({ shopeeAuthProvider: vi.fn() }));
vi.mock("@/lib/sales-channels/tiktokshop/service", () => ({ tiktokShopAuthProvider: vi.fn() }));

import { updateMercadoLivreStock } from "@/lib/sales-channels/mercadolivre/api";
import type { ConnectionRow, StockPublicationJob } from "@/lib/sales-channels/repository";
import { updateShopeeStock } from "@/lib/sales-channels/shopee/api";
import { classifyPublishOutcome, isStockPublishEnabled, runStockPublish, type StockPublisher } from "@/lib/sales-channels/stock-publish";
import { updateTikTokShopInventory } from "@/lib/sales-channels/tiktokshop/api";
import { ConnectionUnavailableError } from "@/lib/sales-channels/tokens";
import { ChannelApiError } from "@/lib/sales-channels/types";
import { describePublishError } from "@/features/sales-channels/stock-schema";

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const connection: ConnectionRow = { id: "c1", tenant_id: "t1", channel: "shopee", status: "connected", external_account_id: "600" };
const job = (over: Partial<StockPublicationJob> = {}): StockPublicationJob => ({
  id: "j1",
  claim_token: "tok-1",
  connection_id: "c1",
  channel: "shopee",
  external_item_id: "800",
  external_variation_id: "11",
  desired_quantity: 4,
  attempts: 0,
  ...over,
});

describe("trava de ambiente e classificação", () => {
  it("só liga com SALES_CHANNEL_STOCK_PUBLISH=enabled", () => {
    expect(isStockPublishEnabled({})).toBe(false);
    expect(isStockPublishEnabled({ SALES_CHANNEL_STOCK_PUBLISH: "true" })).toBe(false);
    expect(isStockPublishEnabled({ SALES_CHANNEL_STOCK_PUBLISH: "enabled" })).toBe(true);
  });

  it("classifica resultados e erros", () => {
    expect(classifyPublishOutcome({ ok: true })).toEqual({ outcome: "confirmed", errorCode: null });
    expect(classifyPublishOutcome({ ok: false, reason: "fulfillment_managed" })).toEqual({ outcome: "blocked", errorCode: "fulfillment_managed" });
    const err = (code: "RATE_LIMITED" | "FORBIDDEN" | "UNAUTHORIZED") => new ChannelApiError({ channel: "shopee", status: 0, code, message: "x" });
    expect(classifyPublishOutcome(err("RATE_LIMITED")).outcome).toBe("retry");
    expect(classifyPublishOutcome(err("UNAUTHORIZED")).outcome).toBe("retry");
    expect(classifyPublishOutcome(err("FORBIDDEN"))).toEqual({ outcome: "blocked", errorCode: "forbidden" });
    expect(classifyPublishOutcome(new ConnectionUnavailableError("needs_reconnection"))).toEqual({ outcome: "retry", errorCode: "needs_reconnection" });
    expect(classifyPublishOutcome(new Error("boom"))).toEqual({ outcome: "retry", errorCode: "unexpected_error" });
  });
});

describe("worker", () => {
  it("desligado: não lê a fila", async () => {
    const claim = vi.fn();
    expect(await runStockPublish(Date.now() + 1000, { enabled: false, claim })).toMatchObject({ skipped: "disabled" });
    expect(claim).not.toHaveBeenCalled();
  });

  it("envia cada linha, conclui com o valor enviado e para quando a fila esvazia", async () => {
    const claim = vi.fn().mockResolvedValueOnce([job(), job({ id: "j2", desired_quantity: 0 })]).mockResolvedValueOnce([]);
    const finish = vi.fn().mockResolvedValue(undefined);
    const shopee: StockPublisher = vi.fn().mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new ChannelApiError({ channel: "shopee", status: 503, code: "SERVER_ERROR", message: "x" }));
    const summary = await runStockPublish(Date.now() + 10_000, {
      enabled: true,
      claim,
      finish,
      loadConnection: vi.fn().mockResolvedValue(connection),
      publishers: { shopee, mercadolivre: vi.fn(), tiktokshop: vi.fn() },
    });
    expect(summary).toEqual({ claimed: 2, confirmed: 1, retry: 1, blocked: 0 });
    expect(finish).toHaveBeenNthCalledWith(1, "j1", "tok-1", 4, "confirmed", null);
    expect(finish).toHaveBeenNthCalledWith(2, "j2", "tok-1", 0, "retry", "server_error");
  });

  it("TikTok Shop: saldo zero não é aceito pela API e fica bloqueado sem chamada", async () => {
    const finish = vi.fn();
    await runStockPublish(Date.now() + 10_000, {
      enabled: true,
      claim: vi.fn().mockResolvedValueOnce([job({ channel: "tiktokshop", desired_quantity: 0 })]).mockResolvedValueOnce([]),
      finish,
      loadConnection: vi.fn().mockResolvedValue({ ...connection, channel: "tiktokshop" }),
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith("j1", "tok-1", 0, "blocked", "zero_not_supported");
  });

  it("canal aceitou mas a resposta se perdeu: volta à fila e o reenvio manda o mesmo saldo absoluto, sem somar (JON-222)", async () => {
    // Canal simulado: grava a quantidade absoluta; na primeira chamada a resposta cai depois de gravar.
    const channel = new Map<string, number>([["800#11", 9]]);
    let lose = true;
    const shopee: StockPublisher = vi.fn(async (_c, j) => {
      channel.set(`${j.external_item_id}#${j.external_variation_id}`, j.desired_quantity);
      if (lose) {
        lose = false;
        throw new TypeError("fetch failed");
      }
      return { ok: true as const };
    });
    const finish = vi.fn().mockResolvedValue(undefined);
    const deps = { enabled: true, finish, loadConnection: vi.fn().mockResolvedValue(connection), publishers: { shopee, mercadolivre: vi.fn(), tiktokshop: vi.fn() } };

    const first = await runStockPublish(Date.now() + 10_000, { ...deps, claim: vi.fn().mockResolvedValueOnce([job()]).mockResolvedValueOnce([]) });
    expect(first).toEqual({ claimed: 1, confirmed: 0, retry: 1, blocked: 0 });
    expect(finish).toHaveBeenLastCalledWith("j1", "tok-1", 4, "retry", "unexpected_error");
    expect(channel.get("800#11")).toBe(4); // o canal já tinha aplicado

    const second = await runStockPublish(Date.now() + 10_000, { ...deps, claim: vi.fn().mockResolvedValueOnce([job({ claim_token: "tok-2", attempts: 1 })]).mockResolvedValueOnce([]) });
    expect(second).toEqual({ claimed: 1, confirmed: 1, retry: 0, blocked: 0 });
    expect(finish).toHaveBeenLastCalledWith("j1", "tok-2", 4, "confirmed", null);
    expect(vi.mocked(shopee).mock.calls.map(([, j]) => [j.external_item_id, j.external_variation_id, j.desired_quantity])).toEqual([
      ["800", "11", 4],
      ["800", "11", 4],
    ]);
    expect(channel.get("800#11")).toBe(4); // mesmo vínculo, mesmo valor: nada duplicado
  });

  it("explica ao lojista por que o envio não foi confirmado", () => {
    expect(describePublishError("zero_not_supported")).toMatch(/TikTok Shop não aceita estoque zero/);
    expect(describePublishError("unexpected_error")).toMatch(/resposta perdida.*nada é somado em dobro/);
    expect(describePublishError("algo_novo")).toBe("O canal recusou o envio. Confira o anúncio no canal.");
    expect(describePublishError(null)).toBeNull();
  });

  it("conexão desconectada ou de outro canal não envia", async () => {
    const finish = vi.fn();
    const shopee = vi.fn();
    await runStockPublish(Date.now() + 10_000, {
      enabled: true,
      claim: vi.fn().mockResolvedValueOnce([job()]).mockResolvedValueOnce([]),
      finish,
      loadConnection: vi.fn().mockResolvedValue({ ...connection, status: "needs_reconnection" }),
      publishers: { shopee, mercadolivre: vi.fn(), tiktokshop: vi.fn() },
    });
    expect(shopee).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith("j1", "tok-1", 4, "retry", "not_connected");
  });
});

describe("Shopee update_stock", () => {
  const auth = { environment: "sandbox" as const, partnerId: "1", partnerKey: "k", accessToken: "tok", shopId: "600" };

  it("envia item, modelo e seller_stock absoluto", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "", response: { failure_list: [], success_list: [{ model_id: 11, stock: 4 }] } }));
    expect(await updateShopeeStock(auth, { itemId: "800", modelId: "11", stock: 4 })).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v2/product/update_stock");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ item_id: 800, stock_list: [{ model_id: 11, seller_stock: [{ stock: 4 }] }] });
  });

  it("item sem modelo usa model_id 0; falha por modelo vira bloqueio", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "", response: { failure_list: [{ model_id: 0, failed_reason: "x" }] } }));
    expect(await updateShopeeStock(auth, { itemId: "800", modelId: null, stock: 0 })).toEqual({ ok: false, reason: "model_rejected" });
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string).stock_list[0].model_id).toBe(0);
  });
});

describe("TikTok Shop Update Inventory", () => {
  const auth = { appKey: "k", appSecret: "s", accessToken: "tok", shopCipher: "ROW_x" };

  it("envia o SKU com a quantidade e o shop_cipher", async () => {
    fetchMock.mockResolvedValueOnce(json({ code: 0, data: {} }));
    expect(await updateTikTokShopInventory(auth, { productId: "777", skuId: "88", quantity: 5 })).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/product/202309/products/777/inventory/update");
    expect(new URL(url).searchParams.get("shop_cipher")).toBe("ROW_x");
    expect(JSON.parse(init.body as string)).toEqual({ skus: [{ id: "88", inventory: [{ quantity: 5 }] }] });
  });

  it("vários armazéns exigem escolha: bloqueia", async () => {
    fetchMock.mockResolvedValueOnce(json({ code: 0, data: { errors: [{ code: 12052990, detail: { sku_id: "88", extra_errors: [{ code: 12019022 }] } }] } }));
    expect(await updateTikTokShopInventory(auth, { productId: "777", skuId: "88", quantity: 5 })).toEqual({ ok: false, reason: "warehouse_required" });
  });
});

describe("Mercado Livre available_quantity", () => {
  it("variação: reenvia todas as variações (as omitidas seriam apagadas) e só muda a alvo", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ id: "MLB1", status: "active", shipping: { logistic_type: "cross_docking" }, variations: [{ id: 15092589430 }, { id: 15092589431 }] }))
      .mockResolvedValueOnce(json({ id: "MLB1" }));
    expect(await updateMercadoLivreStock("tok", { itemId: "MLB1", variationId: "15092589431", quantity: 3 })).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[1]! as [string, RequestInit];
    expect(url).toBe("https://api.mercadolibre.com/items/MLB1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ variations: [{ id: 15092589430 }, { id: 15092589431, available_quantity: 3 }] });
  });

  it("Full não é editável; variação inexistente e anúncio sem variação são recusados sem PUT", async () => {
    fetchMock.mockResolvedValueOnce(json({ id: "MLB1", shipping: { logistic_type: "fulfillment" } }));
    expect(await updateMercadoLivreStock("tok", { itemId: "MLB1", variationId: null, quantity: 3 })).toEqual({ ok: false, reason: "fulfillment_managed" });
    fetchMock.mockResolvedValueOnce(json({ id: "MLB1", variations: [{ id: 1 }] }));
    expect(await updateMercadoLivreStock("tok", { itemId: "MLB1", variationId: "2", quantity: 3 })).toEqual({ ok: false, reason: "variation_not_found" });
    fetchMock.mockResolvedValueOnce(json({ id: "MLB1", variations: [{ id: 1 }] }));
    expect(await updateMercadoLivreStock("tok", { itemId: "MLB1", variationId: null, quantity: 3 })).toEqual({ ok: false, reason: "variation_required" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("anúncio simples usa available_quantity; 400 vira bloqueio", async () => {
    fetchMock.mockResolvedValueOnce(json({ id: "MLB1", variations: [] })).mockResolvedValueOnce(json({ id: "MLB1" }));
    expect(await updateMercadoLivreStock("tok", { itemId: "MLB1", variationId: null, quantity: 0 })).toEqual({ ok: true });
    expect(JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string)).toEqual({ available_quantity: 0 });
    fetchMock.mockResolvedValueOnce(json({ id: "MLB1" })).mockResolvedValueOnce(json({ message: "x" }, 400));
    expect(await updateMercadoLivreStock("tok", { itemId: "MLB1", variationId: null, quantity: 1 })).toEqual({ ok: false, reason: "item_rejected" });
  });
});
