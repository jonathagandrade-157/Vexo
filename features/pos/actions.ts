"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  centsToAmount,
  closeCashSessionSchema,
  describePosError,
  finalizeSaleSchema,
  mapSessionSummary,
  openCashSessionSchema,
  searchCatalogSchema,
  toCents,
  type PosActionResult,
  type PosCatalogItem,
  type PosPaymentMethod,
  type PosSaleResult,
  type PosSessionSummary,
} from "./schema";

const PDV_PATH = "/painel/pdv";

type SupabaseServerClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

/**
 * Loja ativa + permissão pos.operate. A RPC checa de novo com auth.uid()
 * (o operador nunca vem de parâmetro); esta checagem só evita a ida ao
 * banco e devolve uma mensagem clara. Abrir caixa e vender também exigem
 * assinatura com escrita liberada; buscar e fechar o caixa não, para o
 * operador conseguir conferir a gaveta mesmo com a assinatura bloqueada.
 */
async function resolvePosContext(
  options: { requireBillingWrite: boolean },
): Promise<{ supabase: SupabaseServerClient; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) {
    return { error: "Nenhuma loja configurada para esta conta." };
  }

  const { data: allowed } = await supabase.rpc("has_permission", {
    p_tenant_id: membership.tenant.id,
    p_permission_key: "pos.operate",
  });
  if (!allowed) return { error: "Você não tem permissão para operar o PDV." };

  if (options.requireBillingWrite) {
    const billingCheck = await checkBillingWriteAccess(supabase, membership.tenant.id);
    if (!billingCheck.allowed) return { error: billingCheck.message! };
  }

  return { supabase, tenantId: membership.tenant.id };
}

export async function openCashSessionAction(input: { openingAmountCents: number; registerId?: string | null }): Promise<PosActionResult<{ sessionId: string }>> {
  const parsed = openCashSessionSchema.safeParse(input);
  if (!parsed.success) return { status: "error", message: "Informe um valor inicial válido." };

  const context = await resolvePosContext({ requireBillingWrite: true });
  if ("error" in context) return { status: "error", message: context.error };

  const { data, error } = parsed.data.registerId
    ? await context.supabase.rpc("pos_open_register_session", {
        p_tenant_id: context.tenantId,
        p_register_id: parsed.data.registerId,
        p_opening_amount: centsToAmount(parsed.data.openingAmountCents),
      })
    : await context.supabase.rpc("pos_open_cash_session", {
        p_tenant_id: context.tenantId,
        p_opening_amount: centsToAmount(parsed.data.openingAmountCents),
      });
  if (error || typeof data !== "string") return { status: "error", message: describePosError(error?.message) };

  revalidatePath(PDV_PATH);
  return { status: "success", data: { sessionId: data } };
}

interface RawCatalogRow {
  product_id: string;
  variant_id: string | null;
  product_name: string;
  variant_label: string | null;
  sku: string | null;
  barcode: string | null;
  unit_price: number | string;
  stock_quantity: number | null;
  exact_match: boolean | null;
}

export async function searchPosCatalogAction(input: { query: string }): Promise<PosActionResult<PosCatalogItem[]>> {
  const parsed = searchCatalogSchema.safeParse(input);
  if (!parsed.success) return { status: "success", data: [] };

  const context = await resolvePosContext({ requireBillingWrite: false });
  if ("error" in context) return { status: "error", message: context.error };

  const { data, error } = await context.supabase.rpc("pos_search_catalog", {
    p_tenant_id: context.tenantId,
    p_query: parsed.data.query,
  });
  if (error) return { status: "error", message: describePosError(error.message) };

  const rows = (data ?? []) as RawCatalogRow[];
  // JON-196: quais produtos exigem número de série na venda.
  const productIds = [...new Set(rows.map((row) => row.product_id))];
  const tracked = new Set<string>();
  if (productIds.length > 0) {
    const { data: settings } = await context.supabase
      .from("product_serial_settings")
      .select("product_id")
      .eq("tenant_id", context.tenantId)
      .eq("track_serial", true)
      .in("product_id", productIds);
    for (const row of (settings ?? []) as Array<{ product_id: string }>) tracked.add(row.product_id);
  }
  return {
    status: "success",
    data: rows.map((row) => ({
      productId: row.product_id,
      variantId: row.variant_id,
      productName: row.product_name,
      variantLabel: row.variant_label,
      sku: row.sku,
      barcode: row.barcode,
      unitPriceCents: toCents(row.unit_price),
      stockQuantity: row.stock_quantity,
      exactMatch: row.exact_match === true,
      trackSerial: tracked.has(row.product_id),
    })),
  };
}

interface RawSaleResult {
  saleId: string;
  saleNumber: string;
  total: number | string;
  paymentMethod: PosPaymentMethod;
  receivedAmount: number | string;
  changeAmount: number | string;
  replayed: boolean;
  pickupCode?: string | null;
  pickupStatus?: string | null;
}

export async function finalizePosSaleAction(input: unknown): Promise<PosActionResult<PosSaleResult>> {
  const parsed = finalizeSaleSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues.find((i) => i.path[0] === "receivedAmountCents");
    return { status: "error", message: issue ? issue.message : "Revise os itens e o pagamento da venda." };
  }

  const context = await resolvePosContext({ requireBillingWrite: true });
  if ("error" in context) return { status: "error", message: context.error };

  const sale = parsed.data;
  // JON-194: a versão estendida baixa no depósito da filial do caixa e
  // registra cliente, vendedor e retirada em outra filial.
  const serials = sale.serials ?? [];
  // JON-196: com números de série, venda e vínculo das unidades na mesma transação.
  const { data, error } = await context.supabase.rpc(serials.length > 0 ? "pos_finalize_sale_serial" : "pos_finalize_sale_ext", {
    ...(serials.length > 0
      ? { p_serials: serials.map((entry) => ({ product_id: entry.productId, variant_id: entry.variantId, serials: entry.serials })) }
      : {}),
    p_tenant_id: context.tenantId,
    p_cash_session_id: sale.cashSessionId,
    p_idempotency_key: sale.idempotencyKey,
    p_items: sale.items.map((item) => ({ product_id: item.productId, variant_id: item.variantId, quantity: item.quantity })),
    p_payment_method: sale.paymentMethod,
    p_received_amount: sale.paymentMethod === "cash" && sale.receivedAmountCents !== null ? centsToAmount(sale.receivedAmountCents) : null,
    p_expected_total: centsToAmount(sale.expectedTotalCents),
    p_customer_id: sale.customerId ?? null,
    p_salesperson_id: sale.salespersonId ?? null,
    p_pickup_branch_id: sale.pickupBranchId ?? null,
  });
  if (error || !data) return { status: "error", message: describePosError(error?.message) };

  const raw = data as RawSaleResult;
  revalidatePath(PDV_PATH);
  revalidatePath(`${PDV_PATH}/vendas`);
  return {
    status: "success",
    data: {
      saleId: raw.saleId,
      saleNumber: raw.saleNumber,
      totalCents: toCents(raw.total),
      paymentMethod: raw.paymentMethod,
      receivedCents: toCents(raw.receivedAmount),
      changeCents: toCents(raw.changeAmount),
      replayed: raw.replayed,
      pickupCode: raw.pickupCode ?? null,
      pickupStatus: raw.pickupStatus ?? null,
    },
  };
}

export async function closeCashSessionAction(input: {
  cashSessionId: string;
  countedCashCents: number;
  note?: string;
}): Promise<PosActionResult<PosSessionSummary>> {
  const parsed = closeCashSessionSchema.safeParse(input);
  if (!parsed.success) return { status: "error", message: "Informe o valor contado na gaveta." };

  const context = await resolvePosContext({ requireBillingWrite: false });
  if ("error" in context) return { status: "error", message: context.error };

  const { data, error } = await context.supabase.rpc("pos_close_cash_session", {
    p_tenant_id: context.tenantId,
    p_cash_session_id: parsed.data.cashSessionId,
    p_counted_cash: centsToAmount(parsed.data.countedCashCents),
    p_note: parsed.data.note || null,
  });
  if (error || !data) return { status: "error", message: describePosError(error?.message) };

  revalidatePath(PDV_PATH);
  revalidatePath(`${PDV_PATH}/vendas`);
  return { status: "success", data: mapSessionSummary(data as Parameters<typeof mapSessionSummary>[0]) };
}
