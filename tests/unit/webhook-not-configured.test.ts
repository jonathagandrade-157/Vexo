import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Integração opcional sem variáveis (Mercado Pago, Billing/Asaas): os
 * webhooks respondem 503 sem tocar o banco, em vez de 500 com stack para
 * qualquer requisição anônima (achado do teste de segurança de 14/12).
 * Qualquer outro erro continua subindo como antes.
 */
vi.mock("@/lib/payments/registry", () => ({ getGateway: vi.fn() }));
vi.mock("@/lib/payments/vault", () => ({ getPaymentCredentials: vi.fn() }));
vi.mock("@/lib/security/rate-limit", () => ({ getClientIp: vi.fn(() => "127.0.0.1") }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServiceRoleClient: vi.fn() }));
vi.mock("@/features/billing/webhook", () => ({ processAsaasWebhookEvent: vi.fn() }));
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, getBillingEnv: vi.fn() };
});

import { POST as asaasPost } from "@/app/api/webhooks/asaas/route";
import { POST as mercadoPagoPost } from "@/app/api/webhooks/mercadopago/route";
import { processAsaasWebhookEvent } from "@/features/billing/webhook";
import { IntegrationNotConfiguredError, getBillingEnv, getMercadoPagoEnv } from "@/lib/env";
import { getGateway } from "@/lib/payments/registry";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

function post(path: string): NextRequest {
  return new NextRequest(`https://vexoecommerce.vercel.app${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("IntegrationNotConfiguredError", () => {
  it("getMercadoPagoEnv sem variáveis lança o erro tipado, sem valores na mensagem", () => {
    for (const name of ["MERCADO_PAGO_CLIENT_ID", "MERCADO_PAGO_CLIENT_SECRET", "MERCADO_PAGO_WEBHOOK_SECRET", "OAUTH_STATE_SECRET"]) {
      vi.stubEnv(name, "");
    }
    let caught: unknown;
    try {
      getMercadoPagoEnv();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(IntegrationNotConfiguredError);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as IntegrationNotConfiguredError).integration).toBe("mercadopago");
  });
});

describe("webhook do Mercado Pago", () => {
  it("responde 503 sem criar cliente do banco quando a integração não está configurada", async () => {
    vi.mocked(getGateway).mockImplementation(() => {
      throw new IntegrationNotConfiguredError("mercadopago", "não configurado");
    });
    const res = await mercadoPagoPost(post("/api/webhooks/mercadopago?data.id=1"));
    expect(res.status).toBe(503);
    expect(createSupabaseServiceRoleClient).not.toHaveBeenCalled();
  });

  it("outros erros continuam propagando", async () => {
    vi.mocked(getGateway).mockImplementation(() => {
      throw new Error("Preview bloqueado");
    });
    await expect(mercadoPagoPost(post("/api/webhooks/mercadopago?data.id=1"))).rejects.toThrow("Preview bloqueado");
  });
});

describe("webhook do Asaas", () => {
  it("responde 503 sem criar cliente do banco quando o Billing não está configurado", async () => {
    vi.mocked(getBillingEnv).mockImplementation(() => {
      throw new IntegrationNotConfiguredError("billing", "não configurado");
    });
    const res = await asaasPost(post("/api/webhooks/asaas"));
    expect(res.status).toBe(503);
    expect(createSupabaseServiceRoleClient).not.toHaveBeenCalled();
    expect(processAsaasWebhookEvent).not.toHaveBeenCalled();
  });

  it("outros erros continuam propagando", async () => {
    vi.mocked(getBillingEnv).mockImplementation(() => {
      throw new Error("Preview bloqueado");
    });
    await expect(asaasPost(post("/api/webhooks/asaas"))).rejects.toThrow("Preview bloqueado");
  });

  it("com Billing configurado, segue para a validação do token como antes", async () => {
    vi.mocked(getBillingEnv).mockReturnValue({ ASAAS_WEBHOOK_TOKEN: "synthetic-token" } as never);
    vi.mocked(processAsaasWebhookEvent).mockResolvedValue({ httpStatus: 401, outcome: "missing_token" } as never);
    const res = await asaasPost(post("/api/webhooks/asaas"));
    expect(res.status).toBe(401);
    expect(processAsaasWebhookEvent).toHaveBeenCalledWith(expect.anything(), "synthetic-token", null, "{}");
  });
});
