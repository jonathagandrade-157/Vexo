import "server-only";

import { cache } from "react";

import { getTenantMediaPublicUrl } from "@/features/settings/logo-storage";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { StoreBrand } from "./store-brand-model";

/**
 * Uma leitura por request (layout do painel): logo e cor principal da loja
 * da sessão. RLS: o membro lê a própria loja. Falha de leitura não derruba
 * o painel: cai no monograma neutro com o nome que o layout já tem.
 */
export const getStoreBrand = cache(async (tenantId: string, name: string, slug: string): Promise<StoreBrand> => {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from("tenants").select("logo_url, primary_color").eq("id", tenantId).maybeSingle();
  const path = (data?.logo_url as string | null | undefined) ?? null;
  const color = (data?.primary_color as string | null | undefined) ?? null;
  return { name, slug, logoUrl: path ? getTenantMediaPublicUrl(path) : null, primaryColor: color };
});
