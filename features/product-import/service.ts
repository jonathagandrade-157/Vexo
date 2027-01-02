import "server-only";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { getTenantCommercialContext, hasFeature } from "@/features/commercial/tenant-plan";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { saveSimpleProductStock } from "@/features/products/stock";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS_HARD, ImportFileError, parseCsv, type RawSheet } from "./csv";
import { isWindowPending, loadImportContext, loadRowsLimit } from "./load";
import { validateSheet, type ImportMode, type ImportRow, type ValidationResult } from "./validate";
import { isXlsx, parseXlsx } from "./xlsx";

export type { ImportPreviewState, ImportUndoState, PreviewRow } from "./types";
import type { ImportPreviewState, PreviewRow } from "./types";

const GENERIC = "Não foi possível ler o arquivo. Use o modelo para baixar e tente de novo.";

export async function resolveAccess(mode: ImportMode): Promise<{ tenantId: string; supabase: Awaited<ReturnType<typeof createSupabaseServerClient>> } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const tenantId = membership.tenant.id;

  const keys = mode === "products" ? ["products.create", "products.update"] : ["products.update"];
  for (const key of keys) {
    const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: key });
    if (!allowed) return { error: "Você não tem permissão para importar." };
  }
  // O recurso é do plano (chave `bulk_import`, ligada pelo MASTER): vale no servidor, nunca só na tela.
  if (!hasFeature(await getTenantCommercialContext(tenantId), "bulk_import")) {
    return { error: "A importação por planilha não está incluída no seu plano atual." };
  }
  const billing = await checkBillingWriteAccess(supabase, tenantId);
  if (!billing.allowed) return { error: billing.message! };
  const { data: access } = await supabase.rpc("tenant_access_status", { p_tenant_id: tenantId });
  if (access !== "ACTIVE" && access !== "TRIALING") return { error: "Sua loja não está com acesso ativo no momento. Verifique o status da sua assinatura." };
  return { tenantId, supabase };
}

async function readSheet(formData: FormData): Promise<{ sheet: RawSheet; fileName: string; mode: ImportMode } | { error: string }> {
  const mode = formData.get("mode");
  if (mode !== "products" && mode !== "stock") return { error: "Escolha o que importar: produtos ou estoque." };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Escolha um arquivo .csv ou .xlsx." };
  if (file.size > IMPORT_MAX_BYTES) return { error: `O arquivo passa de ${IMPORT_MAX_BYTES / 1024 / 1024} MB. Divida em partes menores.` };
  const fileName = file.name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120) || "planilha";
  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    if (isXlsx(buffer)) return { sheet: parseXlsx(buffer), fileName, mode };
    if (/\.xls$/i.test(fileName)) return { error: "O formato .xls antigo não é aceito. Salve como .xlsx ou .csv." };
    return { sheet: parseCsv(new TextDecoder("utf-8").decode(buffer)), fileName, mode };
  } catch (error) {
    return { error: error instanceof ImportFileError ? error.message : GENERIC };
  }
}

async function validateUpload(formData: FormData) {
  const read = await readSheet(formData);
  if ("error" in read) return read;
  const access = await resolveAccess(read.mode);
  if ("error" in access) return access;
  const rowsLimit = await loadRowsLimit(access.supabase, access.tenantId, IMPORT_MAX_ROWS_HARD);
  if (rowsLimit === 0) return { error: "O seu plano não tem um limite de linhas configurado para importação. Fale com a Only Seller." };
  const { ctx } = await loadImportContext(access.supabase, access.tenantId, read.mode, rowsLimit);
  return { ...read, ...access, result: validateSheet(read.sheet, ctx) };
}

const trim = (r: ImportRow): PreviewRow => ({ line: r.line, status: r.status, label: r.label, messages: r.messages, warnings: r.warnings, action: r.action });

export async function previewImport(formData: FormData): Promise<ImportPreviewState> {
  const v = await validateUpload(formData);
  if ("error" in v) return { status: "error", message: v.error };
  const { error } = await v.supabase.from("product_import_batches").select("id", { head: true, count: "exact" }).eq("tenant_id", v.tenantId);
  return {
    status: "preview",
    mode: v.mode,
    fileName: v.fileName,
    rows: v.result.rows.map(trim),
    counts: v.result.counts,
    fatal: v.result.fatal,
    windowPending: isWindowPending(error),
  };
}

const CHUNK = 200;

export async function applyImport(formData: FormData): Promise<ImportPreviewState> {
  // A confirmação valida DE NOVO no servidor: nada do que o navegador mostrou na prévia é confiado.
  const v = await validateUpload(formData);
  if ("error" in v) return { status: "error", message: v.error };
  if (v.result.fatal) return { status: "error", message: v.result.fatal };
  const { supabase, tenantId, mode } = v;
  const okRows = v.result.rows.filter((r) => r.status === "ok");
  if (okRows.length === 0) return { status: "error", message: "Nenhuma linha está pronta para entrar. Ajuste o arquivo e tente de novo." };

  const { data: batch, error: batchError } = await supabase
    .from("product_import_batches")
    .insert({ tenant_id: tenantId, mode, file_name: v.fileName })
    .select("id")
    .single();
  if (batchError || !batch) {
    return { status: "error", message: isWindowPending(batchError) ? "A gravação da importação fica disponível depois da janela de manutenção. A prévia já funciona." : "Não foi possível iniciar a importação. Tente novamente." };
  }

  const failures: { line: number; message: string }[] = [];
  let created = 0;
  let updated = 0;
  const items: Record<string, unknown>[] = [];
  const fail = (line: number, message: string) => failures.push({ line, message });
  const limitMessage = "Limite de produtos do plano atingido.";

  if (mode === "stock") {
    for (const row of okRows) {
      const s = row.stock!;
      // Sem "estoque mínimo" na planilha, o mínimo que a loja já tinha fica como está.
      const saved = await saveSimpleProductStock(supabase, tenantId, s.productId, s.after, s.lowStockThreshold ?? s.beforeLow ?? undefined);
      if (!saved) { fail(row.line, "Não foi possível gravar o estoque."); continue; }
      updated += 1;
      items.push({ tenant_id: tenantId, batch_id: batch.id, line: row.line, action: "update-stock", product_id: s.productId, before_stock: s.before, before_low: s.beforeLow, after_stock: s.after });
    }
  } else {
    let limitHit = false;
    for (let from = 0; from < okRows.length; from += CHUNK) {
      for (const row of okRows.slice(from, from + CHUNK)) {
        if (limitHit) { fail(row.line, limitMessage); continue; }
        const p = row.product!;
        const { data: inserted, error } = await supabase.from("products").insert({
          tenant_id: tenantId, category_id: p.categoryId ?? null, name: p.name, slug: p.slug, description: p.description ?? null,
          price: p.price, promotional_price: p.promotionalPrice ?? null, sku: p.sku ?? null, barcode: p.barcode ?? null,
          weight: p.weight ?? null, height: p.height ?? null, width: p.width ?? null, length: p.length ?? null, status: "inactive",
        }).select("id").single();
        if (error || !inserted) {
          if (error?.code === "VX011") { limitHit = true; fail(row.line, limitMessage); }
          else if (error?.code === "VX010") fail(row.line, "Não foi possível verificar o limite do plano.");
          else if (error?.code === "23505") fail(row.line, "Já existe um produto com esse nome, SKU ou código de barras.");
          else fail(row.line, "Não foi possível criar este produto.");
          continue;
        }
        if (p.stockQuantity !== undefined) {
          const saved = await saveSimpleProductStock(supabase, tenantId, inserted.id, p.stockQuantity, p.lowStockThreshold);
          if (!saved) fail(row.line, "Produto criado, mas o estoque não foi gravado. Ajuste pelo painel.");
        }
        created += 1;
        items.push({ tenant_id: tenantId, batch_id: batch.id, line: row.line, action: "create", product_id: inserted.id, sku: p.sku ?? null, after_stock: p.stockQuantity ?? null });
      }
    }
  }

  for (let from = 0; from < items.length; from += CHUNK) {
    const { error } = await supabase.from("product_import_items").insert(items.slice(from, from + CHUNK));
    if (error) return { status: "error", message: "Os produtos entraram, mas o histórico não foi gravado; por isso não dá para desfazer. Fale com o suporte." };
  }
  const skipped = v.result.counts.skip;
  const failed = v.result.counts.error + failures.length;
  await supabase.from("product_import_batches").update({ created_count: created, updated_count: updated, skipped_count: skipped, failed_count: failed }).eq("id", batch.id);

  revalidatePath("/painel/produtos");
  revalidatePath("/painel/produtos/importar");
  return { status: "applied", mode, batchId: batch.id as string, created, updated, skipped, failed, failures: failures.slice(0, 50) };
}

