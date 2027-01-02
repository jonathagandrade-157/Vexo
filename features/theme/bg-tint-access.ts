import "server-only";

import { getTenantCommercialContext, hasFeature } from "@/features/commercial/tenant-plan";

/** Chaves em `features`/`plan_features` (rascunho `supabase/migrations/20270102124000_logo_color.sql`) que o MASTER liga e desliga por plano. */
export const SOFT_BACKGROUND_FEATURE = "soft_background";
export const LOGO_COLOR_FEATURE = "logo_color_suggestion";

/**
 * O fundo com toque leve é um recurso do plano: sem a chave (plano que não libera, MASTER desligou ou rascunho SQL ainda
 * não aplicado) o painel desenha o fundo neutro e a opção nem aparece. Fail-closed, como `hasFeature` em geral.
 */
export async function isSoftBackgroundAllowed(tenantId: string): Promise<boolean> {
  return hasFeature(await getTenantCommercialContext(tenantId), SOFT_BACKGROUND_FEATURE);
}

export async function isLogoColorSuggestionAllowed(tenantId: string): Promise<boolean> {
  return hasFeature(await getTenantCommercialContext(tenantId), LOGO_COLOR_FEATURE);
}
