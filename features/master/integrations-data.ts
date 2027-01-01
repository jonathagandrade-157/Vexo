import "server-only";

import { vercelCredentialConfigured } from "@/features/master/domains-data";
import { evaluateIntegrations, type IntegrationStatus } from "@/features/master/integrations";

/** Estado das integrações neste ambiente. A Vercel usa a mesma checagem da tela de Domínios, para as duas nunca discordarem. */
export function getPlatformIntegrations(): IntegrationStatus[] {
  return evaluateIntegrations(process.env, { "vercel-domains": vercelCredentialConfigured() });
}
