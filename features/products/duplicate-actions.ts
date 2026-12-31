"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { erpAuthorityMessage } from "@/features/erp/erp-schema";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { slugify } from "@/lib/utils/slugify";
import { buildCopyPlan, copyName, MAX_COPY_ATTEMPTS, remapOptionValueIds } from "./duplicate-logic";
import { getProductOptionsWithValues, getProductVariants } from "./variants-data";

export type DuplicateProductState = { status: "success"; productId: string; skippedVariants: number } | { status: "error"; message: string };

const idSchema = z.string().uuid();

/**
 * JON-272 parte B — duplica um produto como rascunho (inativo) "<nome> (cópia)". O que a cópia leva e o que fica de fora
 * está em `duplicate-logic.ts`. Mesma permissão de criar produto (`products.create`), mesma checagem de acesso da loja e mesmo
 * limite de plano da criação (o gatilho do banco responde VX011); a origem só é lida dentro da própria loja.
 *
 * Sem migration e sem função no banco: são várias gravações em sequência pela sessão da pessoa (a RLS vale em todas). Se uma
 * falhar depois de o produto existir, a cópia incompleta é apagada (as linhas filhas saem em cascata); se nem isso for permitido,
 * a mensagem diz para conferir/apagar a cópia em Produtos.
 */
export async function duplicateProductAction(productId: string): Promise<DuplicateProductState> {
  const parsedId = idSchema.safeParse(productId);
  if (!parsedId.success) return { status: "error", message: "Produto inválido." };

  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { status: "error", message: "Nenhuma loja configurada para esta conta." };
  const tenantId = membership.tenant.id;

  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: "products.create" });
  if (!allowed) return { status: "error", message: "Você não tem permissão para esta ação." };
  const billingCheck = await checkBillingWriteAccess(supabase, tenantId);
  if (!billingCheck.allowed) return { status: "error", message: billingCheck.message! };
  const { data: accessStatus } = await supabase.rpc("tenant_access_status", { p_tenant_id: tenantId });
  if (accessStatus !== "ACTIVE" && accessStatus !== "TRIALING") {
    return { status: "error", message: "Sua loja não está com acesso ativo no momento. Verifique o status da sua assinatura." };
  }

  const { data: source } = await supabase
    .from("products")
    .select("id, name, description, price, promotional_price, category_id, weight, height, width, length")
    .eq("id", parsedId.data)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!source) return { status: "error", message: "Produto não encontrado." };

  const [options, variants, inventoryResult] = await Promise.all([
    getProductOptionsWithValues(supabase, tenantId, source.id),
    getProductVariants(supabase, tenantId, source.id),
    supabase.from("product_inventory").select("variant_id, low_stock_threshold, average_cost_cents").eq("tenant_id", tenantId).eq("product_id", source.id),
  ]);
  if (inventoryResult.error) return { status: "error", message: "Não foi possível ler o produto. Tente novamente." };

  const plan = buildCopyPlan({
    product: source,
    options,
    variants,
    inventory: (inventoryResult.data ?? []).map((row) => ({
      variantId: row.variant_id as string | null,
      lowStockThreshold: row.low_stock_threshold as number | null,
      averageCostCents: row.average_cost_cents === null ? null : Number(row.average_cost_cents),
    })),
  });

  // 1) O produto: "(cópia)", "(cópia 2)"… até achar um nome (e endereço) livre na loja.
  let created: { id: string } | null = null;
  for (let attempt = 1; attempt <= MAX_COPY_ATTEMPTS && !created; attempt += 1) {
    const name = copyName(source.name, attempt);
    const { data, error } = await supabase
      .from("products")
      .insert({ tenant_id: tenantId, name, slug: slugify(name), ...plan.product })
      .select("id")
      .single();
    if (!error) {
      created = data;
      break;
    }
    if (error.code === "23505") continue;
    const erpBlocked = erpAuthorityMessage(error.message);
    if (erpBlocked) return { status: "error", message: erpBlocked };
    if (error.code === "VX011") return { status: "error", message: "Você atingiu o limite de produtos do seu plano atual. Faça upgrade para continuar cadastrando produtos." };
    if (error.code === "VX010") return { status: "error", message: "Não foi possível verificar o limite do seu plano. Tente novamente ou contate o suporte." };
    return { status: "error", message: "Não foi possível duplicar o produto. Tente novamente." };
  }
  if (!created) return { status: "error", message: "Já existem muitas cópias deste produto. Renomeie uma delas e tente de novo." };
  const newProductId = created.id;

  async function abandon(message: string): Promise<DuplicateProductState> {
    const { error } = await supabase.from("products").delete().eq("id", newProductId).eq("tenant_id", tenantId);
    return {
      status: "error",
      message: error ? `${message} A cópia ficou incompleta: confira em Produtos e apague-a.` : `${message} Nada foi copiado.`,
    };
  }

  // 2) Opções e valores (ids novos; o mapa serve para remontar as variações).
  const valueIdMap = new Map<string, string>();
  for (const option of plan.options) {
    const { data: optionRow, error: optionError } = await supabase
      .from("product_options")
      .insert({ tenant_id: tenantId, product_id: newProductId, name: option.name, position: option.position })
      .select("id")
      .single();
    if (optionError) return abandon("Não foi possível copiar as opções do produto.");
    if (option.values.length === 0) continue;
    const { data: valueRows, error: valuesError } = await supabase
      .from("product_option_values")
      .insert(option.values.map((value) => ({ tenant_id: tenantId, product_option_id: optionRow.id, value: value.value, position: value.position })))
      .select("id, value");
    if (valuesError || !valueRows) return abandon("Não foi possível copiar os valores das opções.");
    for (const value of option.values) {
      const inserted = valueRows.find((row) => row.value === value.value);
      if (!inserted) return abandon("Não foi possível copiar os valores das opções.");
      valueIdMap.set(value.sourceId, inserted.id);
    }
  }

  // 3) Variações: preço, promocional e ativa/inativa; SKU e código de barras ficam vazios (precisam ser únicos).
  const variantIdMap = new Map<string, string>();
  for (const variant of plan.variants) {
    const optionValueIds = remapOptionValueIds(variant.sourceValueIds, valueIdMap);
    if (!optionValueIds) return abandon("Não foi possível copiar as variações do produto.");
    const { data: variantRow, error: variantError } = await supabase
      .from("product_variants")
      .insert({
        tenant_id: tenantId,
        product_id: newProductId,
        price: variant.price,
        promotional_price: variant.promotional_price,
        is_active: variant.is_active,
        option_value_ids: optionValueIds,
      })
      .select("id")
      .single();
    if (variantError || !variantRow) return abandon(erpAuthorityMessage(variantError?.message ?? "") ?? "Não foi possível copiar as variações do produto.");
    variantIdMap.set(variant.sourceId, variantRow.id);
  }

  // 4) Estoque: cada linha começa em 0; o custo médio e o aviso de estoque baixo acompanham a origem.
  const inventoryRows = plan.inventory.map((row) => ({
    tenant_id: tenantId,
    product_id: newProductId,
    variant_id: row.sourceVariantId === null ? null : (variantIdMap.get(row.sourceVariantId) ?? null),
    stock_quantity: row.stock_quantity,
    low_stock_threshold: row.low_stock_threshold,
    average_cost_cents: row.average_cost_cents,
  }));
  if (inventoryRows.some((row, index) => plan.inventory[index]!.sourceVariantId !== null && row.variant_id === null)) {
    return abandon("Não foi possível copiar o estoque das variações.");
  }
  const { error: inventoryError } = await supabase.from("product_inventory").insert(inventoryRows);
  if (inventoryError) return abandon("Não foi possível preparar o estoque da cópia.");

  revalidatePath("/painel/produtos");
  return { status: "success", productId: newProductId, skippedVariants: plan.skippedVariantIds.length };
}
