import "server-only";

import { getCurrentPlatformAdminIdentity } from "@/features/master/current-admin";
import { getMfaSession } from "@/features/mfa/state";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type PostLoginDestination = "/master" | "/painel" | "/onboarding" | "/cadastro" | "/2fa/verificar";

/**
 * Etapa 19 — único ponto que decide para onde um usuário autenticado deve
 * ir (após login, ou ao revisitar /login ou /cadastro já logado). Reaproveita
 * exatamente as mesmas fontes que já protegem as rotas — nunca decide
 * autorização por conta própria:
 *   - getCurrentPlatformAdminIdentity() (Etapa 14, features/master/current-admin.ts)
 *     — a mesma checagem que app/master/layout.tsx usa.
 *   - getCurrentMembership() (Etapa 5, features/painel/current-tenant.ts,
 *     que por sua vez usa resolveActiveTenantForUser de
 *     features/onboarding/resolve-tenant.ts) — a mesma checagem que
 *     app/painel/layout.tsx usa.
 *
 * A regra OWNER-only para /onboarding espelha deliberadamente
 * app/painel/layout.tsx:41-42 (só o OWNER consegue completar o
 * onboarding; qualquer outro papel com onboarding pendente vai para
 * /painel, que já sabe renderizar o estado informativo inerte) — nunca
 * duplica a autorização em si, só a mesma decisão de destino.
 *
 * Este dispatcher nunca É a autorização: app/master/layout.tsx e
 * app/painel/layout.tsx continuam sendo a autoridade real de cada rota,
 * mesmo que este destino "feliz" esteja errado por algum motivo.
 */
export async function resolvePostLoginDestination(): Promise<PostLoginDestination> {
  // K2 — 2FA ativo e código ainda não digitado nesta sessão: o passo seguinte é sempre a verificação (nunca /cadastro).
  const mfa = await getMfaSession();
  if (mfa?.hasVerifiedFactor && mfa.currentLevel !== "aal2") return "/2fa/verificar";

  // K2 — a identidade decide o destino; o passo do 2FA (/2fa/verificar, /2fa/ativar) é do layout de /master.
  const admin = await getCurrentPlatformAdminIdentity();
  if (admin) return "/master";

  const membership = await getCurrentMembership();
  if (!membership) return "/cadastro";

  const onboardingPending = membership.tenant.onboarding_completed_at === null;
  if (onboardingPending && membership.roleKey === "OWNER") {
    // create_tenant and start_trial are separate transactions. The browser
    // cookie may have expired before the owner retries in a new session.
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.from("subscriptions").select("id").eq("tenant_id", membership.tenant.id).maybeSingle();
    return error || !data ? "/cadastro" : "/onboarding";
  }

  return "/painel";
}
