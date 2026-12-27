/**
 * JON-222: o Pix (QR e copia e cola) de um pedido pelo WhatsApp só existe
 * enquanto a loja ainda não confirmou o pagamento e o pedido não foi
 * cancelado. Antes, getPixPaymentDetails não olhava status nem
 * payment_status, e a página seguia oferecendo o Pix depois de pago ou
 * cancelado: risco de pagar duas vezes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rows: { orders: Record<string, unknown> | null; tenants: Record<string, unknown> | null } = { orders: null, tenants: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServiceRoleClient: () => ({
    from: (table: "orders" | "tenants") => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({ data: rows[table], error: null }),
      };
      return chain;
    },
  }),
}));

import { getPixPaymentDetails } from "@/features/checkout/pix-payment";

const WAITING = {
  order_number: "PED000123",
  order_source: "whatsapp",
  payment_channel: "external",
  requested_payment_method: "pix",
  status: "PENDING",
  payment_status: "EXTERNAL",
  total: 120,
};

beforeEach(() => {
  rows.orders = { ...WAITING };
  rows.tenants = {
    pix_enabled: true,
    pix_key: "loja@example.test",
    pix_key_type: "email",
    pix_recipient_name: "Loja Sintetica",
    address_city: "Sao Paulo",
  };
});

// `cache` do React não deduplica fora de um render; cada chamada lê de novo.
const details = (orderId = crypto.randomUUID()) => getPixPaymentDetails("tenant-sintetico", orderId);

describe("getPixPaymentDetails — só enquanto espera a loja (JON-222)", () => {
  it("aguardando a loja: devolve o QR e o copia e cola com o total do pedido", async () => {
    const pix = await details();
    expect(pix?.amount).toBe(120);
    expect(pix?.copyPasteCode).toContain("PED000123");
    expect(pix?.qrCodeSvg).toContain("<svg");
  });

  it.each([
    ["pagamento confirmado pela loja", { payment_status: "APPROVED", status: "PAID" }],
    ["confirmado e já em preparação", { payment_status: "APPROVED", status: "PREPARING" }],
    ["pedido cancelado antes do pagamento", { payment_status: "EXTERNAL", status: "CANCELLED" }],
    ["cancelado com pagamento aprovado", { payment_status: "APPROVED", status: "CANCELLED" }],
  ])("%s: não devolve Pix", async (_label, overrides) => {
    rows.orders = { ...WAITING, ...overrides };
    expect(await details()).toBeNull();
  });

  it("pedido pelo checkout com gateway continua sem Pix externo", async () => {
    rows.orders = { ...WAITING, order_source: "vexo_checkout", payment_channel: "gateway", requested_payment_method: null, payment_status: "PENDING" };
    expect(await details()).toBeNull();
  });
});
