import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/features/onboarding/resolve-tenant", () => ({ resolveActiveTenantForUser: vi.fn() }));
vi.mock("@/lib/env", () => ({
  getMercadoLivreEnv: vi.fn(),
  getSalesChannelConfiguration: vi.fn(() => ({ mercadolivre: true, shopee: false, tiktokshop: false })),
  getPublicEnv: vi.fn(() => ({ NEXT_PUBLIC_SITE_URL: "http://localhost:3000" })),
}));
vi.mock("@/lib/sales-channels/mercadolivre/oauth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sales-channels/mercadolivre/oauth")>()),
  exchangeMercadoLivreCode: vi.fn(),
}));
vi.mock("@/lib/sales-channels/mercadolivre/api", () => ({ getMercadoLivreUser: vi.fn() }));
vi.mock("@/lib/sales-channels/repository", () => ({ connectSalesChannelAccount: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { cookies } from "next/headers";
import { GET } from "@/app/api/oauth/mercadolivre/callback/route";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { getMercadoLivreEnv, getSalesChannelConfiguration } from "@/lib/env";
import { getMercadoLivreUser } from "@/lib/sales-channels/mercadolivre/api";
import { exchangeMercadoLivreCode } from "@/lib/sales-channels/mercadolivre/oauth";
import { salesChannelAttemptCookie, startSalesChannelOAuth } from "@/lib/sales-channels/oauth-state";
import { connectSalesChannelAccount } from "@/lib/sales-channels/repository";
import { ChannelApiError } from "@/lib/sales-channels/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createOAuthAttempt, createOAuthState } from "@/lib/security/oauth-state";

const SECRET = "a-test-oauth-state-secret-32bytes";
const TENANT_A = "11111111-1111-1111-1111-111111111111";
const TENANT_B = "22222222-2222-2222-2222-222222222222";
const COOKIE = salesChannelAttemptCookie("mercadolivre");
const TOKENS = { accessToken: "APP_USR-secret-access", refreshToken: "TG-secret-refresh", expiresAt: new Date(Date.now() + 21_600_000), refreshExpiresAt: null, userId: "456" };

function request(params: Record<string, string>): NextRequest {
  const url = new URL("http://localhost:3000/api/oauth/mercadolivre/callback");
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return new NextRequest(url);
}

function location(response: Response): URL {
  return new URL(response.headers.get("location")!);
}

function installCookie(value: string | undefined) {
  const store = {
    get: vi.fn((name: string) => (name === COOKIE && value ? { value } : undefined)),
    delete: vi.fn(),
  };
  vi.mocked(cookies).mockResolvedValue(store as never);
  return store;
}

function signedIn(tenantId: string, allowed = true) {
  vi.mocked(resolveActiveTenantForUser).mockResolvedValue({ tenant: { id: tenantId } } as never);
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ rpc: vi.fn().mockResolvedValue({ data: allowed }) } as never);
}

function startFlow(tenantId = TENANT_A) {
  const attempt = startSalesChannelOAuth(tenantId, "mercadolivre", SECRET);
  installCookie(attempt.cookieValue);
  return attempt;
}

describe("GET /api/oauth/mercadolivre/callback", () => {
  beforeEach(() => {
    vi.mocked(getMercadoLivreEnv).mockReturnValue({ MERCADO_LIVRE_CLIENT_ID: "123", MERCADO_LIVRE_CLIENT_SECRET: "client-secret", OAUTH_STATE_SECRET: SECRET });
    vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: true, shopee: false, tiktokshop: false });
    vi.mocked(exchangeMercadoLivreCode).mockResolvedValue(TOKENS);
    vi.mocked(getMercadoLivreUser).mockResolvedValue({ id: "456", nickname: "LOJA_TESTE", siteId: "MLB" });
    vi.mocked(connectSalesChannelAccount).mockResolvedValue({ ok: true, connectionId: "conn-1" });
  });
  afterEach(() => vi.clearAllMocks());

  it("autorização negada no Mercado Livre: oauth_denied, cookie apagado", async () => {
    const store = installCookie("x");
    const response = await GET(request({ error: "access_denied", state: "s" }));
    expect(location(response).searchParams.get("error")).toBe("oauth_denied");
    expect(store.delete).toHaveBeenCalled();
    expect(exchangeMercadoLivreCode).not.toHaveBeenCalled();
  });

  it("state adulterado: invalid_state, nunca troca o code", async () => {
    const { state } = startFlow();
    const response = await GET(request({ code: "TG-code", state: `${state}x` }));
    expect(location(response).searchParams.get("error")).toBe("invalid_state");
    expect(exchangeMercadoLivreCode).not.toHaveBeenCalled();
  });

  it("sem o cookie PKCE do navegador que iniciou: invalid_state", async () => {
    const { state } = startSalesChannelOAuth(TENANT_A, "mercadolivre", SECRET);
    installCookie(undefined);
    const response = await GET(request({ code: "TG-code", state }));
    expect(location(response).searchParams.get("error")).toBe("invalid_state");
  });

  it("state emitido para outro fluxo OAuth (mesmo segredo base) é recusado", async () => {
    const state = createOAuthState(TENANT_A, SECRET);
    installCookie(createOAuthAttempt(state, SECRET).cookieValue);
    const response = await GET(request({ code: "TG-code", state }));
    expect(location(response).searchParams.get("error")).toBe("invalid_state");
  });

  it("sessão de outro lojista no retorno: session_mismatch, nada é gravado", async () => {
    const { state } = startFlow(TENANT_A);
    signedIn(TENANT_B);
    const response = await GET(request({ code: "TG-code", state }));
    expect(location(response).searchParams.get("error")).toBe("session_mismatch");
    expect(exchangeMercadoLivreCode).not.toHaveBeenCalled();
    expect(connectSalesChannelAccount).not.toHaveBeenCalled();
  });

  it("usuário sem sales_channels.manage: session_mismatch", async () => {
    const { state } = startFlow(TENANT_A);
    signedIn(TENANT_A, false);
    const response = await GET(request({ code: "TG-code", state }));
    expect(location(response).searchParams.get("error")).toBe("session_mismatch");
    expect(exchangeMercadoLivreCode).not.toHaveBeenCalled();
  });

  it("sucesso: troca com o verifier PKCE, vincula a conta à loja do state e não vaza token", async () => {
    const { state } = startFlow(TENANT_A);
    signedIn(TENANT_A);
    const response = await GET(request({ code: "TG-code", state }));

    expect(location(response).pathname).toBe("/painel/canais");
    expect(location(response).searchParams.get("connected")).toBe("mercadolivre");
    expect(exchangeMercadoLivreCode).toHaveBeenCalledWith(
      expect.objectContaining({ code: "TG-code", redirectUri: "http://localhost:3000/api/oauth/mercadolivre/callback", codeVerifier: expect.any(String) }),
    );
    expect(connectSalesChannelAccount).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT_A, channel: "mercadolivre", externalAccountId: "456", externalAccountName: "LOJA_TESTE", externalSiteId: "MLB" }),
    );
    const serialized = `${response.headers.get("location")} ${await response.text()}`;
    expect(serialized).not.toContain("APP_USR-secret-access");
    expect(serialized).not.toContain("TG-secret-refresh");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("conta já conectada a outra loja: account_in_use", async () => {
    const { state } = startFlow(TENANT_A);
    signedIn(TENANT_A);
    vi.mocked(connectSalesChannelAccount).mockResolvedValue({ ok: false, reason: "account_in_use" });
    const response = await GET(request({ code: "TG-code", state }));
    expect(location(response).searchParams.get("error")).toBe("account_in_use");
  });

  it("usuário colaborador em vez do administrador: operator_user", async () => {
    const { state } = startFlow(TENANT_A);
    signedIn(TENANT_A);
    vi.mocked(exchangeMercadoLivreCode).mockRejectedValue(new ChannelApiError({ channel: "mercadolivre", status: 400, code: "OPERATOR_USER", message: "x" }));
    const response = await GET(request({ code: "TG-code", state }));
    expect(location(response).searchParams.get("error")).toBe("operator_user");
  });

  it("conta de outro país: unsupported_site, nada é gravado", async () => {
    const { state } = startFlow(TENANT_A);
    signedIn(TENANT_A);
    vi.mocked(getMercadoLivreUser).mockResolvedValue({ id: "456", nickname: "X", siteId: "MLA" });
    const response = await GET(request({ code: "TG-code", state }));
    expect(location(response).searchParams.get("error")).toBe("unsupported_site");
    expect(connectSalesChannelAccount).not.toHaveBeenCalled();
  });

  it("integração não configurada no ambiente: not_configured", async () => {
    const { state } = startFlow(TENANT_A);
    vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: false, shopee: false, tiktokshop: false });
    const response = await GET(request({ code: "TG-code", state }));
    expect(location(response).searchParams.get("error")).toBe("not_configured");
  });
});
