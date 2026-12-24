import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/billing/access-guard", () => ({ checkBillingWriteAccess: vi.fn() }));
vi.mock("@/features/onboarding/resolve-tenant", () => ({ resolveActiveTenantForUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { closeCashSessionAction, finalizePosSaleAction, openCashSessionAction, searchPosCatalogAction } from "@/features/pos/actions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const SESSION = "44444444-4444-4444-8444-444444444444";
const KEY = "55555555-5555-4555-8555-555555555555";
const PRODUCT = "66666666-6666-4666-8666-666666666666";
const VARIANT = "77777777-7777-4777-8777-777777777777";

type RpcHandler = (fn: string, args: Record<string, unknown>) => { data: unknown; error?: { message: string } | null };

/** product_serial_settings: produtos que exigem número de série (JON-196). */
let trackedProducts: string[] = [];

function signedIn(permissions: string[], handler: RpcHandler = () => ({ data: null })) {
  vi.mocked(resolveActiveTenantForUser).mockResolvedValue({ tenant: { id: TENANT_A, onboarding_completed_at: "2026-01-01" } } as never);
  const rpc = vi.fn((fn: string, args: Record<string, unknown>) => {
    if (fn === "has_permission") return Promise.resolve({ data: args.p_tenant_id === TENANT_A && permissions.includes(args.p_permission_key as string) });
    return Promise.resolve({ error: null, ...handler(fn, args) });
  });
  const from = vi.fn(() => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      in: (_column: string, ids: string[]) => Promise.resolve({ data: trackedProducts.filter((id) => ids.includes(id)).map((product_id) => ({ product_id })), error: null }),
    };
    return chain;
  });
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ rpc, from } as never);
  return rpc;
}

const sale = {
  cashSessionId: SESSION,
  idempotencyKey: KEY,
  items: [{ productId: PRODUCT, variantId: VARIANT, quantity: 1 }],
  paymentMethod: "cash",
  receivedAmountCents: 10000,
  expectedTotalCents: 8000,
};

describe("Server Actions do PDV", () => {
  beforeEach(() => {
    vi.mocked(checkBillingWriteAccess).mockResolvedValue({ allowed: true } as never);
  });
  afterEach(() => vi.clearAllMocks());

  it("sem pos.operate: nada chega às funções do PDV", async () => {
    const rpc = signedIn([]);
    expect(await openCashSessionAction({ openingAmountCents: 10000 })).toEqual({ status: "error", message: "Você não tem permissão para operar o PDV." });
    expect(await finalizePosSaleAction(sale)).toMatchObject({ status: "error" });
    expect(rpc.mock.calls.every(([fn]) => fn === "has_permission")).toBe(true);
  });

  it("abre o caixa convertendo centavos para reais; a loja vem da sessão, nunca do cliente", async () => {
    const rpc = signedIn(["pos.operate"], () => ({ data: SESSION }));
    const result = await openCashSessionAction({ openingAmountCents: 10000 });
    expect(result).toEqual({ status: "success", data: { sessionId: SESSION } });
    expect(rpc).toHaveBeenCalledWith("pos_open_cash_session", { p_tenant_id: TENANT_A, p_opening_amount: 100 });
  });

  it("finaliza enviando chave de idempotência, itens, recebido e total esperado em reais", async () => {
    const rpc = signedIn(["pos.operate"], () => ({
      data: { saleId: "s1", saleNumber: "PDV000001", total: "80.00", paymentMethod: "cash", receivedAmount: "100.00", changeAmount: "20.00", replayed: false },
    }));
    const result = await finalizePosSaleAction(sale);
    expect(result).toEqual({
      status: "success",
      data: { saleId: "s1", saleNumber: "PDV000001", totalCents: 8000, paymentMethod: "cash", receivedCents: 10000, changeCents: 2000, replayed: false, pickupCode: null, pickupStatus: null },
    });
    // JON-194: a versão estendida baixa no depósito da filial do caixa.
    expect(rpc).toHaveBeenCalledWith("pos_finalize_sale_ext", {
      p_tenant_id: TENANT_A,
      p_cash_session_id: SESSION,
      p_idempotency_key: KEY,
      p_items: [{ product_id: PRODUCT, variant_id: VARIANT, quantity: 1 }],
      p_payment_method: "cash",
      p_received_amount: 100,
      p_expected_total: 80,
      p_customer_id: null,
      p_salesperson_id: null,
      p_pickup_branch_id: null,
    });
  });

  it("envia cliente, vendedor e filial de retirada quando informados", async () => {
    const rpc = signedIn(["pos.operate"], () => ({
      data: { saleId: "s3", saleNumber: "PDV000003", total: 80, paymentMethod: "pix", receivedAmount: 80, changeAmount: 0, replayed: false, pickupCode: "123456", pickupStatus: "awaiting_transfer" },
    }));
    const result = await finalizePosSaleAction({ ...sale, paymentMethod: "pix", receivedAmountCents: null, customerId: PRODUCT, salespersonId: VARIANT, pickupBranchId: SESSION });
    expect(rpc).toHaveBeenCalledWith("pos_finalize_sale_ext", expect.objectContaining({ p_customer_id: PRODUCT, p_salesperson_id: VARIANT, p_pickup_branch_id: SESSION }));
    expect(result).toMatchObject({ status: "success", data: { pickupCode: "123456", pickupStatus: "awaiting_transfer" } });
  });

  it("abre o caixa escolhido quando há vários", async () => {
    const rpc = signedIn(["pos.operate"], () => ({ data: SESSION }));
    await openCashSessionAction({ openingAmountCents: 5000, registerId: VARIANT });
    expect(rpc).toHaveBeenCalledWith("pos_open_register_session", { p_tenant_id: TENANT_A, p_register_id: VARIANT, p_opening_amount: 50 });
  });

  it("Pix não envia valor recebido", async () => {
    const rpc = signedIn(["pos.operate"], () => ({
      data: { saleId: "s2", saleNumber: "PDV000002", total: 50, paymentMethod: "pix", receivedAmount: 50, changeAmount: 0, replayed: false },
    }));
    await finalizePosSaleAction({ ...sale, paymentMethod: "pix", receivedAmountCents: 999999, expectedTotalCents: 5000 });
    expect(rpc).toHaveBeenCalledWith("pos_finalize_sale_ext", expect.objectContaining({ p_payment_method: "pix", p_received_amount: null }));
  });

  it("dinheiro insuficiente é recusado antes do banco", async () => {
    const rpc = signedIn(["pos.operate"]);
    const result = await finalizePosSaleAction({ ...sale, receivedAmountCents: 5000 });
    expect(result).toEqual({ status: "error", message: "O valor recebido é menor que o total." });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("erro do banco vira mensagem para o operador", async () => {
    signedIn(["pos.operate"], () => ({ data: null, error: { message: "insufficient stock for product Camiseta básica" } }));
    expect(await finalizePosSaleAction(sale)).toEqual({ status: "error", message: "Estoque insuficiente para Camiseta básica. Ajuste a quantidade." });
  });

  it("assinatura bloqueada impede abrir caixa e vender, mas não fechar o caixa", async () => {
    vi.mocked(checkBillingWriteAccess).mockResolvedValue({ allowed: false, message: "Assinatura bloqueada." } as never);
    signedIn(["pos.operate"], () => ({
      data: {
        id: SESSION,
        status: "closed",
        openedAt: "2026-12-22T10:00:00Z",
        openedByName: null,
        closedAt: "2026-12-22T18:00:00Z",
        closedByName: null,
        openingAmount: 100,
        cashSalesTotal: 80,
        expectedCash: 180,
        pixTotal: 50,
        cardTotal: 0,
        salesTotal: 130,
        saleCount: 2,
        countedCash: 180,
        cashDifference: 0,
        closingNote: null,
      },
    }));
    expect(await openCashSessionAction({ openingAmountCents: 0 })).toEqual({ status: "error", message: "Assinatura bloqueada." });
    expect(await finalizePosSaleAction(sale)).toEqual({ status: "error", message: "Assinatura bloqueada." });
    const closed = await closeCashSessionAction({ cashSessionId: SESSION, countedCashCents: 18000 });
    expect(closed).toMatchObject({ status: "success", data: { expectedCashCents: 18000, differenceCents: 0 } });
  });

  it("busca curta não consulta o banco; busca válida mapeia preço e saldo", async () => {
    const rpc = signedIn(["pos.operate"], () => ({
      data: [
        { product_id: PRODUCT, variant_id: VARIANT, product_name: "Camiseta", variant_label: "Preta / M", sku: "CAM", barcode: null, unit_price: "50.00", stock_quantity: 9, exact_match: true },
      ],
    }));
    expect(await searchPosCatalogAction({ query: "c" })).toEqual({ status: "success", data: [] });
    expect(rpc).not.toHaveBeenCalled();
    const result = await searchPosCatalogAction({ query: "CAM" });
    expect(result).toEqual({
      status: "success",
      data: [{ productId: PRODUCT, variantId: VARIANT, productName: "Camiseta", variantLabel: "Preta / M", sku: "CAM", barcode: null, unitPriceCents: 5000, stockQuantity: 9, exactMatch: true, trackSerial: false }],
    });
    trackedProducts = [PRODUCT];
    expect(await searchPosCatalogAction({ query: "CAM" })).toMatchObject({ status: "success", data: [{ trackSerial: true }] });
    trackedProducts = [];
  });

  it("venda com número de série usa a função atômica e traduz série indisponível", async () => {
    const rpc = signedIn(["pos.operate"], (fn) =>
      fn === "pos_finalize_sale_serial"
        ? { data: { saleId: "s1", saleNumber: "PDV000001", total: 80, paymentMethod: "cash", receivedAmount: 100, changeAmount: 20, replayed: false } }
        : { data: null },
    );
    const result = await finalizePosSaleAction({ ...sale, serials: [{ productId: PRODUCT, variantId: VARIANT, serials: ["SN-001"] }] });
    expect(result.status).toBe("success");
    expect(rpc).toHaveBeenCalledWith("pos_finalize_sale_serial", expect.objectContaining({ p_serials: [{ product_id: PRODUCT, variant_id: VARIANT, serials: ["SN-001"] }] }));

    signedIn(["pos.operate"], () => ({ data: null, error: { message: "serial number not available: SN-001" } }));
    expect(await finalizePosSaleAction({ ...sale, serials: [{ productId: PRODUCT, variantId: VARIANT, serials: ["SN-001"] }] })).toEqual({
      status: "error",
      message: "O número de série SN-001 já foi vendido ou não está em estoque.",
    });
    expect((await finalizePosSaleAction({ ...sale, serials: [{ productId: PRODUCT, variantId: VARIANT, serials: ["x"] }] })).status).toBe("error"); // série curta
  });
});
