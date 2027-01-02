import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));
vi.mock("@/features/billing/access-guard", () => ({ checkBillingWriteAccess: vi.fn() }));
vi.mock("@/features/onboarding/resolve-tenant", () => ({ resolveActiveTenantForUser: vi.fn() }));
vi.mock("@/lib/env", () => ({
  getMercadoLivreEnv: vi.fn(() => ({ MERCADO_LIVRE_CLIENT_ID: "123", MERCADO_LIVRE_CLIENT_SECRET: "s", OAUTH_STATE_SECRET: "a-test-oauth-state-secret-32bytes" })),
  getSalesChannelConfiguration: vi.fn(() => ({ mercadolivre: true, shopee: false, tiktokshop: false })),
  getPublicEnv: vi.fn(() => ({ NEXT_PUBLIC_SITE_URL: "http://localhost:3000" })),
}));
vi.mock("@/lib/sales-channels/mercadolivre/oauth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sales-channels/mercadolivre/oauth")>()),
  revokeMercadoLivreAuthorization: vi.fn(),
}));
vi.mock("@/lib/sales-channels/mercadolivre/service", () => ({ syncMercadoLivreConnection: vi.fn() }));
vi.mock("@/lib/sales-channels/repository", () => ({
  getConnectionForTenant: vi.fn(),
  disconnectSalesChannel: vi.fn(),
  createTokenStore: vi.fn(() => ({ getCredentials: vi.fn().mockResolvedValue({ accessToken: "APP_USR-a" }) })),
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { cookies } from "next/headers";
import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { connectMercadoLivreAction, disconnectSalesChannelAction, syncSalesChannelNowAction } from "@/features/sales-channels/actions";
import { initialSalesChannelActionState } from "@/features/sales-channels/schema";
import { getSalesChannelConfiguration } from "@/lib/env";
import { syncMercadoLivreConnection } from "@/lib/sales-channels/mercadolivre/service";
import { disconnectSalesChannel, getConnectionForTenant } from "@/lib/sales-channels/repository";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const TENANT_A = "11111111-1111-1111-1111-111111111111";
const TENANT_B = "22222222-2222-2222-2222-222222222222";

function signedIn(tenantId: string, permissions: string[]) {
  vi.mocked(resolveActiveTenantForUser).mockResolvedValue({ tenant: { id: tenantId, onboarding_completed_at: "2026-01-01" } } as never);
  vi.mocked(createSupabaseServerClient).mockResolvedValue({
    rpc: vi.fn((_fn: string, args: { p_tenant_id: string; p_permission_key: string }) =>
      Promise.resolve({ data: args.p_tenant_id === tenantId && permissions.includes(args.p_permission_key) }),
    ),
  } as never);
}

function form(channel: string) {
  const data = new FormData();
  data.set("channel", channel);
  return data;
}

const cookieStore = { set: vi.fn() };

describe("Server Actions de canais de venda", () => {
  beforeEach(() => {
    vi.mocked(cookies).mockResolvedValue(cookieStore as never);
    vi.mocked(checkBillingWriteAccess).mockResolvedValue({ allowed: true } as never);
    vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: true, shopee: false, tiktokshop: false });
  });
  afterEach(() => vi.clearAllMocks());

  it("conectar sem sales_channels.manage (ex.: MANAGER só com view): recusado, sem cookie nem redirect", async () => {
    signedIn(TENANT_A, ["sales_channels.view"]);
    const result = await connectMercadoLivreAction(initialSalesChannelActionState, new FormData());
    expect(result).toEqual({ status: "error", message: "Você não tem permissão para esta ação." });
    expect(cookieStore.set).not.toHaveBeenCalled();
  });

  it("conectar: grava cookie HttpOnly restrito ao callback e redireciona ao Mercado Livre com PKCE", async () => {
    signedIn(TENANT_A, ["sales_channels.manage"]);
    const err = await connectMercadoLivreAction(initialSalesChannelActionState, new FormData()).catch((e) => e);
    expect(err.message).toBe("NEXT_REDIRECT");
    const url = new URL(err.url);
    expect(url.host).toBe("auth.mercadolivre.com.br");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(cookieStore.set).toHaveBeenCalledWith(
      "vexo_sc_mercadolivre_oauth",
      expect.any(String),
      expect.objectContaining({ httpOnly: true, sameSite: "lax", path: "/api/oauth/mercadolivre/callback" }),
    );
  });

  it("conectar com integração não configurada: mensagem clara, sem redirect", async () => {
    signedIn(TENANT_A, ["sales_channels.manage"]);
    vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: false, shopee: false, tiktokshop: false });
    const result = await connectMercadoLivreAction(initialSalesChannelActionState, new FormData());
    expect(result.status).toBe("error");
    expect(result.message).toMatch(/não foi configurada/);
  });

  it("sincronizar usa sempre a conexão da loja da sessão, nunca uma informada pelo cliente", async () => {
    signedIn(TENANT_A, ["sales_channels.manage"]);
    vi.mocked(getConnectionForTenant).mockResolvedValue({ id: "conn-A", tenant_id: TENANT_A, channel: "mercadolivre", status: "connected", external_account_id: "456" });
    vi.mocked(syncMercadoLivreConnection).mockResolvedValue({ status: "succeeded", runId: "r", resumed: false, counters: { inserted: 2, updated: 1, unchanged: 0, pages: 1 }, errorCode: null, needsReconnection: false });

    const data = form("mercadolivre");
    data.set("connection_id", "conn-B");
    data.set("tenant_id", TENANT_B);
    const result = await syncSalesChannelNowAction(initialSalesChannelActionState, data);

    expect(getConnectionForTenant).toHaveBeenCalledWith(TENANT_A, "mercadolivre");
    expect(vi.mocked(syncMercadoLivreConnection).mock.calls[0]![0].id).toBe("conn-A");
    expect(result).toEqual({ status: "success", message: "Sincronização concluída: 2 pedido(s) novo(s), 1 atualizado(s)." });
  });

  it("sincronizar sem permissão de gestão: recusado antes de qualquer acesso à conexão", async () => {
    signedIn(TENANT_A, ["sales_channels.view"]);
    const result = await syncSalesChannelNowAction(initialSalesChannelActionState, form("mercadolivre"));
    expect(result.status).toBe("error");
    expect(getConnectionForTenant).not.toHaveBeenCalled();
    expect(syncMercadoLivreConnection).not.toHaveBeenCalled();
  });

  it("desconectar: apaga a conexão da loja da sessão", async () => {
    signedIn(TENANT_A, ["sales_channels.manage"]);
    vi.mocked(getConnectionForTenant).mockResolvedValue({ id: "conn-A", tenant_id: TENANT_A, channel: "mercadolivre", status: "connected", external_account_id: "456" });
    vi.mocked(disconnectSalesChannel).mockResolvedValue(true);
    const result = await disconnectSalesChannelAction(initialSalesChannelActionState, form("mercadolivre"));
    expect(result.status).toBe("success");
    expect(disconnectSalesChannel).toHaveBeenCalledWith({ connectionId: "conn-A", tenantId: TENANT_A, status: "disconnected", errorCode: null });
  });

  it("canal inválido é recusado", async () => {
    signedIn(TENANT_A, ["sales_channels.manage"]);
    const result = await disconnectSalesChannelAction(initialSalesChannelActionState, form("amazon"));
    expect(result).toEqual({ status: "error", message: "Canal inválido." });
  });

  it("loja inadimplente bloqueada para escrita: não sincroniza", async () => {
    signedIn(TENANT_A, ["sales_channels.manage"]);
    vi.mocked(checkBillingWriteAccess).mockResolvedValue({ allowed: false, message: "Regularize a assinatura." } as never);
    const result = await syncSalesChannelNowAction(initialSalesChannelActionState, form("mercadolivre"));
    expect(result).toEqual({ status: "error", message: "Regularize a assinatura." });
  });
});
