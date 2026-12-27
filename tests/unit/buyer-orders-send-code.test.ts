/**
 * JON-222 "Meus pedidos": Resend fora do ar ou recusando não quebra nada e
 * não vaza e-mail nem código para o Sentry (só o nome do erro).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.fn();
const captureMessage = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@sentry/nextjs", () => ({ captureMessage }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

const { sendBuyerLoginCode } = await import("@/features/buyer-orders/send-code");
const input = { to: "ana@example.test", storeName: "Loja Sintética", code: "123456", minutes: 10, tenantId: "t1" };

describe("envio do código", () => {
  beforeEach(() => {
    send.mockReset();
    captureMessage.mockReset();
    vi.stubEnv("RESEND_API_KEY", "re_sintetica");
    vi.stubEnv("EMAIL_FROM", "loja@example.test");
  });

  it("Resend fora do ar (exceção): devolve false e registra sem e-mail nem código", async () => {
    send.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(sendBuyerLoginCode(input)).resolves.toBe(false);
    const logged = JSON.stringify(captureMessage.mock.calls);
    expect(logged).toContain("TypeError");
    expect(logged).not.toContain("ana@example.test");
    expect(logged).not.toContain("123456");
  });

  it("Resend recusa: devolve false e registra só o nome do erro", async () => {
    send.mockResolvedValueOnce({ data: null, error: { name: "rate_limit_exceeded", message: "ana@example.test" } });
    await expect(sendBuyerLoginCode(input)).resolves.toBe(false);
    const logged = JSON.stringify(captureMessage.mock.calls);
    expect(logged).toContain("rate_limit_exceeded");
    expect(logged).not.toContain("ana@example.test");
  });

  it("envio aceito: true", async () => {
    send.mockResolvedValueOnce({ data: { id: "x" }, error: null });
    await expect(sendBuyerLoginCode(input)).resolves.toBe(true);
  });
});
