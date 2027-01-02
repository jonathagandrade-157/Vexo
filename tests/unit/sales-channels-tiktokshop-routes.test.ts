import { createHmac } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const afterCallbacks: Array<() => Promise<void> | void> = [];
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn((cb: () => Promise<void> | void) => {
    afterCallbacks.push(cb);
  }),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/features/onboarding/resolve-tenant", () => ({ resolveActiveTenantForUser: vi.fn() }));
vi.mock("@/lib/env", () => ({
  getTikTokShopEnv: vi.fn(),
  getSalesChannelConfiguration: vi.fn(),
  getPublicEnv: vi.fn(() => ({ NEXT_PUBLIC_SITE_URL: "https://loja.example" })),
}));
vi.mock("@/lib/sales-channels/repository", () => ({ connectSalesChannelAccount: vi.fn(), setShopCipher: vi.fn() }));
vi.mock("@/lib/sales-channels/tiktokshop/push", () => ({ recordTikTokShopPush: vi.fn(), processTikTokShopPush: vi.fn() }));
vi.mock("@/lib/security/rate-limit", () => ({ checkRateLimit: vi.fn(), getClientIp: vi.fn(() => "203.0.113.9") }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { cookies } from "next/headers";
import { GET as callbackGET } from "@/app/api/oauth/tiktokshop/callback/route";
import { POST as webhookPOST } from "@/app/api/webhooks/tiktokshop/route";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { getSalesChannelConfiguration, getTikTokShopEnv } from "@/lib/env";
import { salesChannelAttemptCookie, startSalesChannelOAuth } from "@/lib/sales-channels/oauth-state";
import { connectSalesChannelAccount, setShopCipher } from "@/lib/sales-channels/repository";
import { exchangeTikTokShopCode, getTikTokShopAuthorizedShops, searchTikTokShopOrders } from "@/lib/sales-channels/tiktokshop/api";
import { processTikTokShopPush, recordTikTokShopPush } from "@/lib/sales-channels/tiktokshop/push";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const SECRET = "a-test-oauth-state-secret-32bytes";
const APP_KEY = "test-app-key";
const APP_SECRET = "test-app-secret-not-real";
const TENANT_A = "11111111-1111-1111-1111-111111111111";
const COOKIE = salesChannelAttemptCookie("tiktokshop");
const SHOP = { id: "7494049642642441621", name: "Loja BR", region: "BR", seller_type: "LOCAL", cipher: "ROW_cipher_teste", code: "BRX" };
const SCOPES = ["seller.authorization.info", "seller.order.info", "seller.product.basic"];

const fetchMock = vi.fn();
function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function tokenBody(overrides: Record<string, unknown> = {}) {
  return {
    code: 0,
    message: "success",
    data: {
      access_token: "TTP_access_not_real",
      access_token_expire_in: 1767000000,
      refresh_token: "TTP_refresh_not_real",
      refresh_token_expire_in: 1798000000,
      seller_name: "Vendedor",
      seller_base_region: "BR",
      user_type: 0,
      granted_scopes: SCOPES,
      ...overrides,
    },
  };
}

function installCookie(value: string | undefined) {
  const store = { get: vi.fn((name: string) => (name === COOKIE && value ? { value } : undefined)), delete: vi.fn() };
  vi.mocked(cookies).mockResolvedValue(store as never);
}
function signedIn(tenantId: string) {
  vi.mocked(resolveActiveTenantForUser).mockResolvedValue({ tenant: { id: tenantId } } as never);
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ rpc: vi.fn().mockResolvedValue({ data: true }) } as never);
}
function callback(params: Record<string, string>) {
  const url = new URL("https://loja.example/api/oauth/tiktokshop/callback");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return callbackGET(new NextRequest(url));
}
const errorOf = (r: Response) => new URL(r.headers.get("location")!).searchParams.get("error");

function startFlow() {
  const attempt = startSalesChannelOAuth(TENANT_A, "tiktokshop", SECRET);
  installCookie(attempt.cookieValue);
  signedIn(TENANT_A);
  return attempt.state;
}

beforeEach(() => {
  afterCallbacks.length = 0;
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: false, shopee: false, tiktokshop: true });
  vi.mocked(getTikTokShopEnv).mockReturnValue({
    TIKTOK_SHOP_APP_KEY: APP_KEY,
    TIKTOK_SHOP_APP_SECRET: APP_SECRET,
    TIKTOK_SHOP_SERVICE_ID: "7000",
    OAUTH_STATE_SECRET: SECRET,
  });
  vi.mocked(connectSalesChannelAccount).mockResolvedValue({ ok: true, connectionId: "conn-tt" });
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true } as never);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("cliente da API", () => {
  it("troca o código com grant_type=authorized_code e lê as datas de expiração", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(tokenBody()));
    const tokens = await exchangeTikTokShopCode({ appKey: APP_KEY, appSecret: APP_SECRET }, "TTP_code");
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.origin + url.pathname).toBe("https://auth.tiktok-shops.com/api/v2/token/get");
    expect(url.searchParams.get("grant_type")).toBe("authorized_code");
    expect(url.searchParams.get("auth_code")).toBe("TTP_code");
    expect(tokens.expiresAt?.toISOString()).toBe(new Date(1767000000 * 1000).toISOString());
    expect(tokens.refreshExpiresAt?.toISOString()).toBe(new Date(1798000000 * 1000).toISOString());
    expect(tokens.grantedScopes).toEqual(SCOPES);
    // Código de uso único: sem nova tentativa automática.
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 503));
    await expect(exchangeTikTokShopCode({ appKey: APP_KEY, appSecret: APP_SECRET }, "TTP_code")).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("busca de pedidos assinada, com token no cabeçalho e shop_cipher na query", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 0, data: { orders: [{ id: "1" }], next_page_token: "abc" } }));
    const result = await searchTikTokShopOrders(
      { appKey: APP_KEY, appSecret: APP_SECRET, accessToken: "tok", shopCipher: "ROW_x" },
      { updatedFrom: new Date(1_766_000_000_000), updatedTo: new Date(1_766_100_000_000), pageToken: null },
    );
    const [rawUrl, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    const url = new URL(rawUrl);
    expect(url.pathname).toBe("/order/202309/orders/search");
    expect(url.searchParams.get("shop_cipher")).toBe("ROW_x");
    expect(url.searchParams.get("sort_field")).toBe("update_time");
    expect(url.searchParams.get("access_token")).toBeNull();
    expect(url.searchParams.get("sign")).toMatch(/^[0-9a-f]{64}$/);
    expect((init.headers as Record<string, string>)["x-tts-access-token"]).toBe("tok");
    expect(JSON.parse(init.body as string)).toEqual({ update_time_ge: 1_766_000_000, update_time_lt: 1_766_100_000 });
    expect(result).toEqual({ orders: [{ id: "1" }], nextPageToken: "abc" });
  });

  it("code diferente de 0 vira erro", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 36009003, message: "Internal error" }));
    await expect(getTikTokShopAuthorizedShops({ appKey: APP_KEY, appSecret: APP_SECRET }, "tok")).rejects.toThrow(/authorized_shops failed/);
  });
});

describe("GET /api/oauth/tiktokshop/callback", () => {
  it("conecta uma loja LOCAL do Brasil e grava o shop_cipher", async () => {
    const state = startFlow();
    fetchMock.mockResolvedValueOnce(jsonResponse(tokenBody())).mockResolvedValueOnce(jsonResponse({ code: 0, data: { shops: [SHOP] } }));
    const res = await callback({ code: "TTP_code", state });
    expect(new URL(res.headers.get("location")!).searchParams.get("connected")).toBe("tiktokshop");
    expect(connectSalesChannelAccount).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT_A, channel: "tiktokshop", externalAccountId: SHOP.id, externalAccountName: "Loja BR", externalSiteId: "BR" }),
    );
    expect(setShopCipher).toHaveBeenCalledWith("conn-tt", "ROW_cipher_teste");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("recusa loja fora do Brasil, vendedor internacional e mais de uma loja", async () => {
    for (const [shops, expected] of [
      [[{ ...SHOP, region: "GB" }], "unsupported_region"],
      [[{ ...SHOP, seller_type: "CROSS_BORDER" }], "unsupported_region"],
      [[SHOP, { ...SHOP, id: "2" }], "multiple_shops"],
      [[], "multiple_shops"],
    ] as const) {
      const state = startFlow();
      fetchMock.mockResolvedValueOnce(jsonResponse(tokenBody())).mockResolvedValueOnce(jsonResponse({ code: 0, data: { shops } }));
      expect(errorOf(await callback({ code: "c", state }))).toBe(expected);
    }
    expect(connectSalesChannelAccount).not.toHaveBeenCalled();
  });

  it("recusa conta que não é de vendedor e escopos faltando", async () => {
    let state = startFlow();
    fetchMock.mockResolvedValueOnce(jsonResponse(tokenBody({ user_type: 1 })));
    expect(errorOf(await callback({ code: "c", state }))).toBe("unsupported_account");
    state = startFlow();
    fetchMock.mockResolvedValueOnce(jsonResponse(tokenBody({ granted_scopes: ["seller.order.info"] })));
    expect(errorOf(await callback({ code: "c", state }))).toBe("missing_scopes");
    expect(connectSalesChannelAccount).not.toHaveBeenCalled();
  });

  it("state inválido, sem cookie ou de outra loja não troca o código", async () => {
    installCookie(undefined);
    signedIn(TENANT_A);
    const attempt = startSalesChannelOAuth(TENANT_A, "tiktokshop", SECRET);
    expect(errorOf(await callback({ code: "c", state: attempt.state }))).toBe("invalid_state");
    const state = startFlow();
    signedIn("22222222-2222-2222-2222-222222222222");
    expect(errorOf(await callback({ code: "c", state }))).toBe("session_mismatch");
    expect(errorOf(await callback({ state }))).toBe("oauth_denied");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loja já ligada a outra loja VEXO", async () => {
    const state = startFlow();
    fetchMock.mockResolvedValueOnce(jsonResponse(tokenBody())).mockResolvedValueOnce(jsonResponse({ code: 0, data: { shops: [SHOP] } }));
    vi.mocked(connectSalesChannelAccount).mockResolvedValueOnce({ ok: false, reason: "account_in_use" });
    expect(errorOf(await callback({ code: "c", state }))).toBe("account_in_use");
    expect(setShopCipher).not.toHaveBeenCalled();
  });
});

describe("POST /api/webhooks/tiktokshop", () => {
  const body = JSON.stringify({ type: 1, tts_notification_id: "n1", shop_id: SHOP.id, timestamp: 1, data: { order_id: "576486316948490001", order_status: "ON_HOLD" } });
  const sign = (raw: string) => createHmac("sha256", APP_SECRET).update(`${APP_KEY}${raw}`).digest("hex");
  const post = (raw: string, authorization: string | null) =>
    webhookPOST(
      new NextRequest("https://loja.example/api/webhooks/tiktokshop", {
        method: "POST",
        body: raw,
        headers: authorization ? { authorization, "content-type": "application/json" } : { "content-type": "application/json" },
      }),
    );

  it("assinatura válida: registra, responde 200 e relê depois", async () => {
    vi.mocked(recordTikTokShopPush).mockResolvedValueOnce(7);
    const res = await post(body, sign(body));
    expect(res.status).toBe(200);
    expect(recordTikTokShopPush).toHaveBeenCalledWith(expect.objectContaining({ kind: "order", orderId: "576486316948490001", dedupeKey: "n:n1" }));
    expect(processTikTokShopPush).not.toHaveBeenCalled();
    await afterCallbacks[0]!();
    expect(processTikTokShopPush).toHaveBeenCalledWith(7, expect.objectContaining({ kind: "order" }));
  });

  it("assinatura inválida ou ausente: 401 sem registrar", async () => {
    expect((await post(body, sign(body + " "))).status).toBe(401);
    expect((await post(body, null)).status).toBe(401);
    expect(recordTikTokShopPush).not.toHaveBeenCalled();
  });

  it("repetida: 200 sem novo processamento", async () => {
    vi.mocked(recordTikTokShopPush).mockResolvedValueOnce(null);
    expect((await post(body, sign(body))).status).toBe(200);
    expect(afterCallbacks).toHaveLength(0);
  });

  it("falha ao registrar pede reenvio; sem configuração 404; limite 429", async () => {
    vi.mocked(recordTikTokShopPush).mockRejectedValueOnce(new Error("db"));
    expect((await post(body, sign(body))).status).toBe(503);
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false } as never);
    expect((await post(body, sign(body))).status).toBe(429);
    vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: false, shopee: false, tiktokshop: false });
    expect((await post(body, sign(body))).status).toBe(404);
  });
});
