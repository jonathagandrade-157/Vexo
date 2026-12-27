/**
 * JON-222 "Meus pedidos": a resposta não revela quem é cliente. Pedir código
 * com e sem pedido devolve o mesmo estado; código errado, vencido, travado
 * ou pedido em outro navegador devolve a mesma frase, no mesmo passo.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const afterTasks: (() => unknown)[] = [];
const sendBuyerLoginCode = vi.fn(async () => true);
let browserHash: string | null = "b".repeat(64);

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }) }));
vi.mock("next/server", () => ({ after: (task: () => unknown) => afterTasks.push(task) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(() => { throw new Error("NEXT_REDIRECT"); }) }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServiceRoleClient: () => ({ rpc }) }));
vi.mock("@/features/storefront/resolve-tenant", () => ({
  resolveStorefrontTenant: async () => ({ status: "ready", tenant: { id: "11111111-1111-4111-8111-111111111111", name: "Loja Sintética", slug: "loja" } }),
}));
vi.mock("@/features/buyer-orders/limits", () => ({ checkCodeRequestLimits: vi.fn(async () => "ok"), checkCodeVerifyLimit: vi.fn(async () => "ok") }));
vi.mock("@/features/buyer-orders/send-code", () => ({ sendBuyerLoginCode }));
vi.mock("@/features/buyer-orders/crypto", () => ({ generateLoginCode: () => "123456", hashLoginCode: () => "c".repeat(64) }));
vi.mock("@/features/buyer-orders/session", () => ({
  BUYER_CODE_TTL_SECONDS: 600,
  BUYER_SESSION_DAYS: 30,
  newBrowserBinding: async () => "b".repeat(64),
  currentBrowserHash: async () => browserHash,
  newSessionToken: () => ({ token: "t", hash: "d".repeat(64) }),
  storeSession: vi.fn(),
  endBuyerSession: vi.fn(),
}));

const { CODE_REJECTED } = await import("@/features/buyer-orders/state");
const { requestBuyerCodeAction, verifyBuyerCodeAction } = await import("@/features/buyer-orders/actions");

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

describe("Meus pedidos: respostas iguais com e sem pedido", () => {
  beforeEach(() => {
    rpc.mockReset();
    sendBuyerLoginCode.mockClear();
    afterTasks.length = 0;
    browserHash = "b".repeat(64);
    vi.stubEnv("RESEND_API_KEY", "re_sintetica");
    vi.stubEnv("EMAIL_FROM", "loja@example.test");
  });

  it("pedir código: mesmo estado com e sem pedido; o e-mail só sai depois da resposta e só com pedido", async () => {
    rpc.mockResolvedValueOnce({ data: false, error: null });
    const without = await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(afterTasks).toHaveLength(0);

    rpc.mockResolvedValueOnce({ data: true, error: null });
    const withOrder = await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(withOrder).toEqual(without);
    expect(withOrder).toEqual({ step: "code", email: "ana@example.test", maskedEmail: "an***@example.test" });
    expect(sendBuyerLoginCode).not.toHaveBeenCalled();
    expect(afterTasks).toHaveLength(1);
    await afterTasks[0]!();
    expect(sendBuyerLoginCode).toHaveBeenCalledTimes(1);
  });

  it.each(["invalid", "expired", "locked"])("código %s: mesma frase e mesmo passo, sem tentativas restantes", async (status) => {
    rpc.mockResolvedValueOnce({ data: { status }, error: null });
    const result = await verifyBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test", code: "000000" }));
    expect(result).toEqual({ step: "code", email: "ana@example.test", maskedEmail: "an***@example.test", error: CODE_REJECTED });
  });

  it("sem o cookie do navegador: a mesma resposta, sem chamar o banco", async () => {
    browserHash = null;
    const result = await verifyBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test", code: "000000" }));
    expect(result).toEqual({ step: "code", email: "ana@example.test", maskedEmail: "an***@example.test", error: CODE_REJECTED });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("sem RESEND_API_KEY ou EMAIL_FROM: indisponível, sem tocar no banco", async () => {
    vi.stubEnv("EMAIL_FROM", "");
    const result = await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(result.step).toBe("email");
    expect(rpc).not.toHaveBeenCalled();
  });
});
