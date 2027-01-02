"use server";

import { revalidatePath } from "next/cache";

import { resolveAccess } from "./service";
import type { ImportUndoState } from "./types";

export async function undoImportAction(batchId: string): Promise<ImportUndoState> {
  const access = await resolveAccess("stock");
  if ("error" in access) return { status: "error", message: access.error };
  // Desfazer apaga os produtos que a importação criou: exige também a permissão de excluir.
  const { data: canDelete } = await access.supabase.rpc("has_permission", { p_tenant_id: access.tenantId, p_permission_key: "products.delete" });
  if (!canDelete) return { status: "error", message: "Você não tem permissão para desfazer esta importação." };
  if (!/^[0-9a-f-]{36}$/i.test(batchId)) return { status: "error", message: "Importação inválida." };
  const { data, error } = await access.supabase.rpc("product_import_undo", { p_batch_id: batchId });
  if (error) {
    if (error.code === "VX021") return { status: "error", message: "Só a última importação pode ser desfeita." };
    if (error.code === "VX020") return { status: "error", message: "Essa importação já foi desfeita." };
    return { status: "error", message: "Não foi possível desfazer. Tente de novo." };
  }
  revalidatePath("/painel/produtos");
  revalidatePath("/painel/produtos/importar");
  const r = data as { removed: number; restored: number; kept: number };
  return { status: "undone", removed: r.removed, restored: r.restored, kept: r.kept };
}
