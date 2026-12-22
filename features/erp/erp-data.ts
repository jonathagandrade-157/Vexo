import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { NATIVE_AUTHORITIES, type ErpAuthorities, type ErpModeChange, type ErpSettings } from "./erp-schema";

/** Configuração ERP da loja (exige `erp.view`; sem permissão devolve null). */
export async function getErpSettings(tenantId: string): Promise<ErpSettings | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("erp_get_settings", { p_tenant_id: tenantId });
  if (error || !data) return null;
  const row = data as { mode: ErpSettings["mode"]; erp_name: string | null; authorities: ErpAuthorities; pending_events: number };
  return {
    mode: row.mode,
    erpName: row.erp_name,
    authorities: { ...NATIVE_AUTHORITIES, ...row.authorities },
    pendingEvents: Number(row.pending_events ?? 0),
  };
}

export async function listErpModeChanges(tenantId: string): Promise<ErpModeChange[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("tenant_erp_mode_changes")
    .select("id, from_mode, to_mode, erp_name, divergences, resolution, changed_by_name, created_at")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(20);
  return (data ?? []).map((r) => ({
    id: r.id as string,
    fromMode: r.from_mode as ErpModeChange["fromMode"],
    toMode: r.to_mode as ErpModeChange["toMode"],
    erpName: (r.erp_name as string | null) ?? null,
    divergences: Number(r.divergences ?? 0),
    resolution: (r.resolution as ErpModeChange["resolution"]) ?? null,
    changedByName: (r.changed_by_name as string | null) ?? null,
    createdAt: r.created_at as string,
  }));
}
