"use server";

import * as Sentry from "@sentry/nextjs";
import { revalidatePath } from "next/cache";

import { normalizeDraft, type DraftZone } from "@/features/shipping/zones-draft";
import { normalizeScheduleDraft } from "@/features/shipping/schedule-draft";
import { saveScheduleWithSession } from "@/features/shipping/schedule-save";
import type { PlatformLimitsActionState, ScheduleActionState } from "@/features/shipping/schedule-state";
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

/**
 * F-1b — agendamento da entrega própria de uma loja, pela ficha dela. Só MASTER, motivo obrigatório, sessão do MASTER no RPC
 * `save_own_delivery_schedule` (o banco confere o papel de novo e grava a auditoria com antes/depois, sem dado de cliente).
 */
export async function saveOwnDeliveryScheduleAsMasterAction(_prev: ScheduleActionState, formData: FormData): Promise<ScheduleActionState> {
  const admin = await getCurrentPlatformAdmin();
  if (!admin) return { status: "error", message: "Acesso restrito à equipe Only Seller." };
  if (admin.role !== "MASTER") return { status: "error", message: "Apenas administradores MASTER podem alterar o agendamento de entrega de uma loja." };

  const tenantId = String(formData.get("tenantId") ?? "");
  if (!UUID.test(tenantId)) return { status: "error", message: "Loja inválida." };

  const reason = String(formData.get("reason") ?? "").trim();
  if (reason.length < 5) return { status: "error", message: "Informe o motivo da alteração (mínimo de 5 caracteres).", issues: [{ slotIndex: null, message: "Informe o motivo da alteração (mínimo de 5 caracteres)." }] };

  let draft;
  try {
    draft = normalizeScheduleDraft(JSON.parse(String(formData.get("schedule") ?? "{}")));
  } catch {
    return { status: "error", message: "Não foi possível ler o agendamento enviado. Recarregue a página e tente de novo." };
  }

  const supabase = await createSupabaseServerClient();
  const result = await saveScheduleWithSession(supabase, tenantId, draft, reason.slice(0, 500));
  if (result.status === "success") {
    console.warn("[master-delivery] agendamento alterado pelo master", { by: admin.userId, tenant: tenantId });
    Sentry.captureMessage("Master: agendamento da entrega própria alterado", { level: "info", extra: { by: admin.userId, tenant: tenantId } });
    revalidatePath(`/master/lojas/${tenantId}`);
    revalidatePath("/painel/configuracoes/entrega");
  }
  return result;
}

const whole = (value: FormDataEntryValue | null) => (typeof value === "string" && /^\d{1,4}$/.test(value.trim()) ? Number(value.trim()) : null);

/**
 * F-1b — tetos e padrões da PLATAFORMA para o agendamento (o que o lojista não pode passar e o que uma loja nova recebe). Só
 * MASTER, motivo obrigatório, RPC com a sessão do MASTER (auditoria sem loja).
 */
export async function saveOwnDeliveryPlatformLimitsAction(_prev: PlatformLimitsActionState, formData: FormData): Promise<PlatformLimitsActionState> {
  const admin = await getCurrentPlatformAdmin();
  if (!admin) return { status: "error", message: "Acesso restrito à equipe Only Seller." };
  if (admin.role !== "MASTER") return { status: "error", message: "Apenas administradores MASTER podem alterar os limites da plataforma." };

  const reason = String(formData.get("reason") ?? "").trim();
  if (reason.length < 5) return { status: "error", message: "Informe o motivo da alteração (mínimo de 5 caracteres)." };

  const values = {
    maxDaysAhead: whole(formData.get("maxDaysAhead")),
    maxSlots: whole(formData.get("maxSlots")),
    maxCapacity: whole(formData.get("maxCapacity")),
    maxLeadHours: whole(formData.get("maxLeadHours")),
    defaultLeadHours: whole(formData.get("defaultLeadHours")),
    defaultMaxDaysAhead: whole(formData.get("defaultMaxDaysAhead")),
    defaultWeekdays: formData.getAll("defaultWeekdays").map((d) => Number(d)).filter((d) => Number.isInteger(d)),
    suggestedSlots: [] as { start: string; end: string }[],
  };
  try {
    const raw: unknown = JSON.parse(String(formData.get("suggestedSlots") ?? "[]"));
    if (!Array.isArray(raw)) throw new Error("not an array");
    values.suggestedSlots = raw.map((s) => ({ start: String((s as { start?: unknown }).start ?? ""), end: String((s as { end?: unknown }).end ?? "") }));
  } catch {
    return { status: "error", message: "Não foi possível ler as faixas sugeridas. Recarregue a página e tente de novo." };
  }
  if ([values.maxDaysAhead, values.maxSlots, values.maxCapacity, values.maxLeadHours, values.defaultLeadHours, values.defaultMaxDaysAhead].some((v) => v === null)) {
    return { status: "error", message: "Preencha todos os números com valores inteiros." };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("save_own_delivery_platform_limits", { p_values: values, p_reason: reason.slice(0, 500) });
  if (error) {
    if (error.code === "42501") return { status: "error", message: "Apenas administradores MASTER podem alterar os limites da plataforma." };
    if (/invalid limits/i.test(error.message ?? "")) return { status: "error", message: "Os valores estão fora do permitido (por exemplo, o padrão acima do teto, ou faixas com horário inválido). Confira os campos." };
    if (/reason required/i.test(error.message ?? "")) return { status: "error", message: "Informe o motivo da alteração (mínimo de 5 caracteres)." };
    return { status: "error", message: "Não foi possível salvar os limites agora. Tente novamente." };
  }
  console.warn("[master-delivery] limites de agendamento alterados pelo master", { by: admin.userId });
  Sentry.captureMessage("Master: limites de agendamento da entrega própria alterados", { level: "info", extra: { by: admin.userId } });
  revalidatePath("/master/configuracoes");
  return { status: "success", message: "Limites e padrões salvos." };
}

