import "server-only";

import { getTenantCommercialContext, hasFeature } from "@/features/commercial/tenant-plan";

/** Chave em `features`/`plan_features` que o MASTER liga e desliga por plano. */
export const CUSTOM_DOMAIN_FEATURE = "custom_domain";

/** Domínio próprio é recurso do plano. Sem a chave (plano que não libera ou MASTER desligou) nada novo é criado. Fail-closed. */
export async function isCustomDomainAllowed(tenantId: string): Promise<boolean> {
  return hasFeature(await getTenantCommercialContext(tenantId), CUSTOM_DOMAIN_FEATURE);
}

export const CUSTOM_DOMAIN_NOT_IN_PLAN_MESSAGE = "O seu plano não inclui domínio próprio. Veja os planos em Assinatura para liberar.";
