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
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/features/onboarding/resolve-tenant", () => ({ resolveActiveTenantForUser: vi.fn() }));
vi.mock("@/lib/env", () => ({
  getShopeeEnv: vi.fn(),
  getCronEnv: vi.fn(() => ({ CRON_SECRET: "cron-secret-for-tests" })),
  getSalesChannelConfiguration: vi.fn(),
  getPublicEnv: vi.fn(() => ({ NEXT_PUBLIC_SITE_URL: "https://loja.example" })),
}));
vi.mock("@/lib/sales-channels/shopee/api", () => ({ exchangeShopeeCode: vi.fn(), getShopeeShopInfo: vi.fn() }));
vi.mock("@/lib/sales-channels/repository", () => ({ connectSalesChannelAccount: vi.fn(), listConnectionsToSync: vi.fn() }));
vi.mock("@/lib/sales-channels/shopee/push", () => ({ recordShopeePush: vi.fn(), processShopeePush: vi.fn(), recoverShopeeLostPushes: vi.fn() }));
vi.mock("@/lib/sales-channels/service", () => ({ SYNCABLE_CHANNELS: ["mercadolivre", "shopee"], syncSalesChannelConnection: vi.fn() }));
vi.mock("@/lib/security/rate-limit", () => ({ checkRateLimit: vi.fn(), getClientIp: vi.fn(() => "203.0.113.9") }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { cookies } from "next/headers";
import { GET as cronGET } from "@/app/api/cron/sync-sales-channels/route";
import { GET as callbackGET } from "@/app/api/oauth/shopee/callback/route";
import { POST as webhookPOST } from "@/app/api/webhooks/shopee/route";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { getSalesChannelConfiguration, getShopeeEnv } from "@/lib/env";
import { salesChannelAttemptCookie, startSalesChannelOAuth } from "@/lib/sales-channels/oauth-state";
import { connectSalesChannelAccount, listConnectionsToSync } from "@/lib/sales-channels/repository";
import { syncSalesChannelConnection } from "@/lib/sales-channels/service";
import { exchangeShopeeCode, getShopeeShopInfo } from "@/lib/sales-channels/shopee/api";
import { processShopeePush, recordShopeePush, recoverShopeeLostPushes } from "@/lib/sales-channels/shopee/push";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const SECRET = "a-test-oauth-state-secret-32bytes";
const PARTNER_KEY = "test-partner-key-not-real";
const TENANT_A = "11111111-1111-1111-1111-111111111111";
const TENANT_B = "22222222-2222-2222-2222-222222222222";
const COOKIE = salesChannelAttemptCookie("shopee");
const TOKENS = { accessToken: "shop-access", refreshToken: "shop-refresh", expiresAt: new Date(Date.now() + 14_400_000), refreshExpiresAt: null, shopIds: ["600001"] };

function installCookie(value: string | undefined) {
  const store = { get: vi.fn((name: string) => (name === COOKIE && value ? { value } : undefined)), delete: vi.fn() };
  vi.mocked(cookies).mockResolvedValue(store as never);
  return store;
}

function signedIn(tenantId: string, allowed = true) {
  vi.mocked(resolveActiveTenantForUser).mockResolvedValue({ tenant: { id: tenantId } } as never);
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ rpc: vi.fn().mockResolvedValue({ data: allowed }) } as never);
}

function callback(params: Record<string, string>) {
  const url = new URL("https://loja.example/api/oauth/shopee/callback");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return callbackGET(new NextRequest(url));
}

function errorOf(response: Response): string | null {
  return new URL(response.headers.get("location")!).searchParams.get("error");
}

beforeEach(() => {
  afterCallbacks.length = 0;
  vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: false, shopee: true, tiktokshop: false });
  vi.mocked(getShopeeEnv).mockReturnValue({ SHOPEE_PARTNER_ID: "2001234", SHOPEE_PARTNER_KEY: PARTNER_KEY, SHOPEE_ENVIRONMENT: "sandbox", OAUTH_STATE_SECRET: SECRET });
  vi.mocked(exchangeShopeeCode).mockResolvedValue(TOKENS);
  vi.mocked(getShopeeShopInfo).mockResolvedValue({ shopName: "Loja Teste", region: "BR", status: "NORMAL" });
  vi.mocked(connectSalesChannelAccount).mockResolvedValue({ ok: true, connectionId: "conn-1" });
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true } as never);
});
afterEach(() => vi.clearAllMocks());

describe("GET /api/oauth/shopee/callback", () => {
  it("fluxo completo: conecta a loja BR com tokens no servidor e sem Referer", async () => {
    const attempt = startSalesChannelOAuth(TENANT_A, "shopee", SECRET);
    const store = installCookie(attempt.cookieValue);
    signedIn(TENANT_A);
    const response = await callback({ code: "c", state: attempt.state, shop_id: "600001" });
    expect(new URL(response.headers.get("location")!).searchParams.get("connected")).toBe("shopee");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(store.delete).toHaveBeenCalledWith({ name: COOKIE, path: "/api/oauth/shopee/callback" });
    expect(vi.mocked(exchangeShopeeCode).mock.calls[0]![1]).toEqual({ code: "c", shopId: "600001", mainAccountId: null });
    expect(connectSalesChannelAccount).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT_A, channel: "shopee", externalAccountId: "600001", externalAccountName: "Loja Teste", externalSiteId: "BR" }),
    );
    expect(response.headers.get("location")).not.toContain("shop-access");
  });

  it("sem code ou loja: oauth_denied, nada é trocado", async () => {
    installCookie("x");
    expect(errorOf(await callback({ state: "s", shop_id: "1" }))).toBe("oauth_denied");
    expect(errorOf(await callback({ code: "c", state: "s" }))).toBe("oauth_denied");
    expect(exchangeShopeeCode).not.toHaveBeenCalled();
  });

  it("state de outro canal ou sem cookie: invalid_state", async () => {
    const mlAttempt = startSalesChannelOAuth(TENANT_A, "mercadolivre", SECRET);
    installCookie(mlAttempt.cookieValue);
    signedIn(TENANT_A);
    expect(errorOf(await callback({ code: "c", state: mlAttempt.state, shop_id: "1" }))).toBe("invalid_state");
    const attempt = startSalesChannelOAuth(TENANT_A, "shopee", SECRET);
    installCookie(undefined);
    expect(errorOf(await callback({ code: "c", state: attempt.state, shop_id: "1" }))).toBe("invalid_state");
    expect(exchangeShopeeCode).not.toHaveBeenCalled();
  });

  it("sessão de outra loja ou sem permissão: session_mismatch", async () => {
    const attempt = startSalesChannelOAuth(TENANT_A, "shopee", SECRET);
    installCookie(attempt.cookieValue);
    signedIn(TENANT_B);
    expect(errorOf(await callback({ code: "c", state: attempt.state, shop_id: "1" }))).toBe("session_mismatch");
    installCookie(attempt.cookieValue);
    signedIn(TENANT_A, false);
    expect(errorOf(await callback({ code: "c", state: attempt.state, shop_id: "1" }))).toBe("session_mismatch");
    expect(exchangeShopeeCode).not.toHaveBeenCalled();
  });

  it("loja fora do Brasil: unsupported_region, nada é gravado", async () => {
    const attempt = startSalesChannelOAuth(TENANT_A, "shopee", SECRET);
    installCookie(attempt.cookieValue);
    signedIn(TENANT_A);
    vi.mocked(getShopeeShopInfo).mockResolvedValue({ shopName: "SG", region: "SG", status: "NORMAL" });
    expect(errorOf(await callback({ code: "c", state: attempt.state, shop_id: "600001" }))).toBe("unsupported_region");
    expect(connectSalesChannelAccount).not.toHaveBeenCalled();
  });

  it("conta principal com várias lojas: multiple_shops", async () => {
    const attempt = startSalesChannelOAuth(TENANT_A, "shopee", SECRET);
    installCookie(attempt.cookieValue);
    signedIn(TENANT_A);
    vi.mocked(exchangeShopeeCode).mockResolvedValue({ ...TOKENS, shopIds: ["1", "2"] });
    expect(errorOf(await callback({ code: "c", state: attempt.state, main_account_id: "77" }))).toBe("multiple_shops");
    expect(connectSalesChannelAccount).not.toHaveBeenCalled();
  });

  it("loja já ligada a outra loja VEXO: account_in_use", async () => {
    const attempt = startSalesChannelOAuth(TENANT_A, "shopee", SECRET);
    installCookie(attempt.cookieValue);
    signedIn(TENANT_A);
    vi.mocked(connectSalesChannelAccount).mockResolvedValue({ ok: false, reason: "account_in_use" });
    expect(errorOf(await callback({ code: "c", state: attempt.state, shop_id: "600001" }))).toBe("account_in_use");
  });

  it("falha na troca: exchange_failed; integração não configurada: not_configured", async () => {
    const attempt = startSalesChannelOAuth(TENANT_A, "shopee", SECRET);
    installCookie(attempt.cookieValue);
    signedIn(TENANT_A);
    vi.mocked(exchangeShopeeCode).mockRejectedValue(new Error("boom"));
    expect(errorOf(await callback({ code: "c", state: attempt.state, shop_id: "600001" }))).toBe("exchange_failed");
    vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: false, shopee: false, tiktokshop: false });
    installCookie(attempt.cookieValue);
    expect(errorOf(await callback({ code: "c", state: attempt.state, shop_id: "600001" }))).toBe("not_configured");
  });
});

describe("POST /api/webhooks/shopee", () => {
  const body = '{"data":{"items":[],"ordersn":"220810QSK8S7BX","status":"PROCESSED","completed_scenario":"","update_time":1660123127},"shop_id":727720655,"code":3,"timestamp":1660123127}';
  const sign = (b: string) => createHmac("sha256", PARTNER_KEY).update(`https://loja.example/api/webhooks/shopee|${b}`).digest("hex");
  const post = (b: string, authorization: string | null) =>
    webhookPOST(
      new NextRequest("https://loja.example/api/webhooks/shopee", {
        method: "POST",
        body: b,
        headers: authorization ? { authorization, "content-type": "application/json" } : { "content-type": "application/json" },
      }),
    );

  it("assinatura válida: 200 com corpo vazio e reconciliação depois da resposta", async () => {
    vi.mocked(recordShopeePush).mockResolvedValue(42);
    const response = await post(body, sign(body));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(recordShopeePush).toHaveBeenCalledWith(expect.objectContaining({ kind: "order_status", orderSn: "220810QSK8S7BX" }));
    expect(processShopeePush).not.toHaveBeenCalled();
    expect(afterCallbacks).toHaveLength(1);
    await afterCallbacks[0]!();
    expect(processShopeePush).toHaveBeenCalledWith(42, expect.objectContaining({ orderSn: "220810QSK8S7BX" }));
  });

  it("notificação repetida já concluída: 200 sem reprocessar", async () => {
    vi.mocked(recordShopeePush).mockResolvedValue(null);
    const response = await post(body, sign(body));
    expect(response.status).toBe(200);
    expect(afterCallbacks).toHaveLength(0);
  });

  it("assinatura inválida ou ausente: 401 sem tocar o banco", async () => {
    expect((await post(body, sign(`${body} `))).status).toBe(401);
    expect((await post(body, null)).status).toBe(401);
    expect(recordShopeePush).not.toHaveBeenCalled();
  });

  it("limite por IP, corpo grande e canal não configurado", async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false } as never);
    expect((await post(body, sign(body))).status).toBe(429);
    const big = "x".repeat(70 * 1024);
    expect((await post(big, sign(big))).status).toBe(413);
    vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: false, shopee: false, tiktokshop: false });
    expect((await post(body, sign(body))).status).toBe(404);
    expect(recordShopeePush).not.toHaveBeenCalled();
  });

  it("falha ao registrar: 503 para a Shopee reenviar", async () => {
    vi.mocked(recordShopeePush).mockRejectedValue(new Error("db down"));
    expect((await post(body, sign(body))).status).toBe(503);
  });
});

describe("GET /api/cron/sync-sales-channels", () => {
  const cron = (auth = "Bearer cron-secret-for-tests") => cronGET(new NextRequest("https://loja.example/api/cron/sync-sales-channels", { headers: { authorization: auth } }));

  it("sem segredo: 401", async () => {
    expect((await cron("Bearer errado")).status).toBe(401);
  });

  it("nenhum canal configurado: nada roda", async () => {
    vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: false, shopee: false, tiktokshop: false });
    expect(await (await cron()).json()).toEqual({ skipped: "not_configured" });
    expect(listConnectionsToSync).not.toHaveBeenCalled();
  });

  it("Shopee configurada: recupera push perdido e sincroniza só as conexões dos canais configurados", async () => {
    vi.mocked(recoverShopeeLostPushes).mockResolvedValue(2);
    vi.mocked(listConnectionsToSync).mockResolvedValue([{ id: "c1", tenant_id: TENANT_A, channel: "shopee", status: "connected", external_account_id: "600001" }]);
    vi.mocked(syncSalesChannelConnection).mockResolvedValue({
      status: "succeeded",
      runId: "r",
      resumed: false,
      counters: { inserted: 3, updated: 1, unchanged: 0, pages: 1 },
      errorCode: null,
      needsReconnection: false,
    });
    const summary = await (await cron()).json();
    expect(vi.mocked(listConnectionsToSync).mock.calls.map((c) => c[0])).toEqual(["shopee"]);
    expect(summary).toMatchObject({ connections: 1, succeeded: 1, inserted: 3, updated: 1, pushes: 2 });
  });
});
