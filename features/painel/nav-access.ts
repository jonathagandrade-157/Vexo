import "server-only";

import { cache } from "react";

import { requiredNavPermissions } from "@/features/painel/nav-model";
import { getTenantCommercialContext } from "@/features/commercial/tenant-plan";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Permissões e features que o usuário atual tem entre as que a árvore de
 * `nav-items` exige. UMA leitura por request (cache), reaproveitada pelo
 * layout (menu) e pelas abas de módulo. O tenant vem sempre da sessão (o
 * chamador passa `membership.tenant.id`), e a RLS continua sendo a
 * autoridade final de cada página.
 */
export const getNavAccess = cache(async (tenantId: string): Promise<{ granted: string[]; unlockedFeatures: string[] }> => {
  const supabase = await createSupabaseServerClient();
  const [checks, commercial] = await Promise.all([
    Promise.all(
      requiredNavPermissions().map(async (permissionKey) => {
        const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: permissionKey });
        return allowed ? permissionKey : null;
      }),
    ),
    getTenantCommercialContext(tenantId),
  ]);
  return {
    granted: checks.filter((p): p is string => Boolean(p)),
    unlockedFeatures: Array.from(commercial.features),
  };
});
