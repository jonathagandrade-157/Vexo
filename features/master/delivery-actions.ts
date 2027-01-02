"use server";

import * as Sentry from "@sentry/nextjs";
import { revalidatePath } from "next/cache";

import { normalizeDraft, type DraftZone } from "@/features/shipping/zones-draft";
import { saveZonesWithSession } from "@/features/shipping/zones-save";
import type { ZonesActionState } from "@/features/shipping/zones-state";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import { getCurrentPlatformAdmin } from "./current-admin";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * F-1a — "tudo que o lojista ajusta, o MASTER também": zonas de entrega própria de uma loja, pela ficha dela. Só MASTER (o
 * suporte só lê); o motivo é obrigatório; a gravação usa a SESSÃO do MASTER no RPC `save_own_delivery_zones`, que confere o
 * papel de novo no banco e grava a auditoria com quem, quando, antes/depois e o motivo — sem service role e sem dado de cliente.
 */
export async function saveOwnDeliveryZonesAsMasterAction(_prev: ZonesActionState, formData: FormData): Promise<ZonesActionState> {
  const admin = await getCurrentPlatformAdmin();
  if (!admin) return { status: "error", message: "Acesso restrito à equipe Only Seller." };
  if (admin.role !== "MASTER") return { status: "error", message: "Apenas administradores MASTER podem alterar as zonas de entrega de uma loja." };

  const tenantId = String(formData.get("tenantId") ?? "");
  if (!UUID.test(tenantId)) return { status: "error", message: "Loja inválida." };

  const reason = String(formData.get("reason") ?? "").trim();
  if (reason.length < 5) return { status: "error", message: "Informe o motivo da alteração (mínimo de 5 caracteres).", issues: [{ zoneIndex: null, message: "Informe o motivo da alteração (mínimo de 5 caracteres)." }] };

  let drafts: DraftZone[];
  try {
    const parsed: unknown = JSON.parse(String(formData.get("zones") ?? "[]"));
    if (!Array.isArray(parsed)) throw new Error("not an array");
    drafts = parsed.map((z) => normalizeDraft(z));
  } catch {
    return { status: "error", message: "Não foi possível ler as zonas enviadas. Recarregue a página e tente de novo." };
  }

  const supabase = await createSupabaseServerClient();
  const result = await saveZonesWithSession(supabase, tenantId, drafts, reason.slice(0, 500));
  if (result.status === "success") {
    console.warn("[master-delivery] zonas alteradas pelo master", { by: admin.userId, tenant: tenantId });
    Sentry.captureMessage("Master: zonas de entrega própria alteradas", { level: "info", extra: { by: admin.userId, tenant: tenantId } });
    revalidatePath(`/master/lojas/${tenantId}`);
    revalidatePath("/painel/configuracoes/entrega");
  }
  return result;
}
