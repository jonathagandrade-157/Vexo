import "server-only";

import { getTenantCommercialContext, hasFeature, type TenantCommercialContext } from "@/features/commercial/tenant-plan";

/** Chave em `features`/`plan_features` que o MASTER liga e desliga por plano. */
export const CUSTOM_DOMAIN_FEATURE = "custom_domain";

export type CustomDomainDenial = "not_in_plan" | "trial" | "inactive";
export type CustomDomainAccess = { allowed: true } | { allowed: false; reason: CustomDomainDenial };

/**
 * Domínio próprio exige as duas coisas: o plano libera o recurso (`custom_domain`, que o MASTER liga por plano) E a assinatura
 * é paga e ativa. No trial não libera ("Disponível após a assinatura"); assinatura suspensa, vencida ou cancelada também não.
 * Fail-closed: sem dado, nega. Pura, para testar sem banco.
 */
export function evaluateCustomDomainAccess(context: Pick<TenantCommercialContext, "status" | "features">): CustomDomainAccess {
  if (!hasFeature(context as TenantCommercialContext, CUSTOM_DOMAIN_FEATURE)) return { allowed: false, reason: "not_in_plan" };
  if (context.status === "TRIALING") return { allowed: false, reason: "trial" };
  if (context.status !== "ACTIVE") return { allowed: false, reason: "inactive" };
  return { allowed: true };
}

export async function getCustomDomainAccess(tenantId: string): Promise<CustomDomainAccess> {
  return evaluateCustomDomainAccess(await getTenantCommercialContext(tenantId));
}

export async function isCustomDomainAllowed(tenantId: string): Promise<boolean> {
  return (await getCustomDomainAccess(tenantId)).allowed;
}

export const CUSTOM_DOMAIN_NOT_IN_PLAN_MESSAGE = "O seu plano não inclui domínio próprio. Veja os planos em Assinatura para liberar.";
export const CUSTOM_DOMAIN_TRIAL_MESSAGE = "Domínio próprio fica disponível após a assinatura. Assine em Assinatura para liberar.";
export const CUSTOM_DOMAIN_INACTIVE_MESSAGE = "A assinatura da loja não está ativa. Regularize em Assinatura para usar domínio próprio.";

export function customDomainDeniedMessage(reason: CustomDomainDenial): string {
  if (reason === "trial") return CUSTOM_DOMAIN_TRIAL_MESSAGE;
  if (reason === "inactive") return CUSTOM_DOMAIN_INACTIVE_MESSAGE;
  return CUSTOM_DOMAIN_NOT_IN_PLAN_MESSAGE;
}
