import "server-only";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import type { AbandonedCartRecord, ResumeNotice } from "./core";
import { isAbandonedCartRecoveryEnabled, toRecord, verifyCartLink } from "./data";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ResumeLinkCheck = { kind: "ready"; record: AbandonedCartRecord } | { kind: "notice"; notice: Extract<ResumeNotice, "expired" | "invalid" | "ordered"> };

/**
 * R-1 — confere o link de retomada SÓ LENDO: assinatura (loja + carrinho + finalidade + validade), plano e se o carrinho já
 * virou pedido. Não cria carrinho, não troca cookie, não mexe no registro. Abrir o link (ou uma prévia dele no WhatsApp ou
 * no e-mail) não muda nada; quem refaz o carrinho é o toque da pessoa no botão (POST).
 */
export async function checkResumeLink(tenantId: string, recordId: string, token: string | null): Promise<ResumeLinkCheck> {
  if (!UUID.test(recordId)) return { kind: "notice", notice: "invalid" };
  const verdict = verifyCartLink("resume", tenantId, recordId, token);
  if (verdict === "expired") return { kind: "notice", notice: "expired" };
  if (verdict !== "valid") return { kind: "notice", notice: "invalid" };
  if (!(await isAbandonedCartRecoveryEnabled(tenantId))) return { kind: "notice", notice: "invalid" };

  const { data } = await createSupabaseServiceRoleClient()
    .from("abandoned_carts")
    .select("id, created_at, updated_at, contact_email, contact_phone, total, items, step, reminded_at, order_id, ordered_at")
    .eq("tenant_id", tenantId)
    .eq("id", recordId)
    .maybeSingle();
  if (!data) return { kind: "notice", notice: "invalid" };
  const record = toRecord(data);
  if (record.orderId) return { kind: "notice", notice: "ordered" };
  return { kind: "ready", record };
}
