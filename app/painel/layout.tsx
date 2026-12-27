import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { BillingGraceBanner } from "@/components/painel/billing-grace-banner";
import { Header } from "@/components/painel/header";
import { MobileBottomNav } from "@/components/painel/mobile-bottom-nav";
import { MAIN_NAV_ITEMS } from "@/components/painel/nav-items";
import { Sidebar } from "@/components/painel/sidebar";
import { getTenantCommercialContext } from "@/features/commercial/tenant-plan";
import { billingGraceDaysElapsed, computeBillingGraceStatus } from "@/features/billing/grace-status";
import { getBlockedTenantStatus } from "@/features/onboarding/resolve-tenant";
import { getUnreadNotificationCount, listRecentNotifications } from "@/features/notifications/data";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Gate server-side único para TODAS as rotas `/painel/*` (arquitetura §6
 * Etapa 5) — cada `page.tsx` sob este layout confia que, ao renderizar,
 * já existe uma membership ativa com onboarding concluído. Nunca confia
 * em tenant_id/role vindo do client: tudo vem de `getCurrentMembership()`
 * (sessão + tenant_members, mesma base que a RLS usa).
 *
 * Os estados pedidos:
 *   1. sem sessão                          → /login
 *   2. sem tenant nenhum (sem membership)  → /sem-loja
 *   2b. único(s) tenant(s) do usuário estão
 *      suspended/deleted (D8 Camada 1)     → estado informativo inerte,
 *      nunca o shell do painel — `activeMemberships()` (`features/
 *      onboarding/resolve-tenant.ts`) já filtra essas linhas antes de
 *      `getCurrentMembership()` retornar, então isso cai no mesmo `if
 *      (!membership)` do caso 2; `getBlockedTenantStatus` só é chamado
 *      aqui para decidir a MENSAGEM, nunca para autorizar nada.
 *   3. tenant com onboarding pendente,
 *      usuário é o OWNER                   → /onboarding
 *   4. tenant com onboarding pendente,
 *      usuário NÃO é o OWNER               → estado informativo inerte
 *      (não redireciona para /onboarding — quem não é OWNER não consegue
 *      completá-lo lá, isso criaria um beco sem saída, não um loop, mas
 *      ainda uma navegação inútil)
 *   5. tenant com onboarding concluído     → shell completo do painel
 */
export default async function PainelLayout({ children }: { children: ReactNode }) {
  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const membership = await getCurrentMembership();
  if (!membership) {
    const blockedStatus = await getBlockedTenantStatus(supabase);
    if (blockedStatus) {
      return (
        <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-margin-mobile text-center md:p-margin-desktop">
          <span className="material-symbols-outlined text-4xl text-error">block</span>
          <div className="flex max-w-[440px] flex-col gap-2">
            <h1 className="font-headline text-headline-sm text-on-surface">
              {blockedStatus === "deleted" ? "Esta loja foi excluída" : "Esta loja está suspensa"}
            </h1>
            <p className="font-body text-body-md text-on-surface-variant">
              O acesso ao painel não está disponível no momento. Fale com o suporte da VEXO para mais informações.
            </p>
          </div>
        </div>
      );
    }
    redirect("/sem-loja");
  }

  if (membership.tenant.onboarding_completed_at === null) {
    if (membership.roleKey === "OWNER") redirect("/onboarding");

    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-margin-mobile text-center md:p-margin-desktop">
        <span className="material-symbols-outlined text-4xl text-on-surface-variant">hourglass_top</span>
        <div className="flex max-w-[440px] flex-col gap-2">
          <h1 className="font-headline text-headline-sm text-on-surface">
            Sua loja ainda está sendo configurada
          </h1>
          <p className="font-body text-body-md text-on-surface-variant">
            O proprietário da loja {membership.tenant.name} ainda não concluiu a configuração
            inicial. Assim que isso acontecer, você poderá acessar o painel.
          </p>
        </div>
      </div>
    );
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name")
    .eq("id", user.id)
    .single();

  const userName = (profile?.full_name as string | undefined) ?? user.email ?? "Usuário";
  const userInitial = userName.trim().charAt(0).toUpperCase() || "?";

  // Etapa 16 §4/§12 — uma única leitura do plano comercial por request,
  // reaproveitada pelo Sidebar (cadeados por feature) e por qualquer
  // page.tsx sob este layout que precise da mesma informação (cache()
  // por request, mesmo padrão de getCurrentMembership).
  const commercialContext = await getTenantCommercialContext(membership.tenant.id);

  // JON-17 — mesmo princípio de commercialContext acima: uma leitura por
  // request, reaproveitada só para exibir o aviso/bloqueio de carência
  // (a autoridade real de bloqueio de escrita continua em cada Server
  // Action, via checkBillingWriteAccess — este banner nunca bloqueia
  // nada sozinho). Ausência de linha em subscriptions (tenant só em
  // trial_records) é sempre "ok", igual à mesma checagem no servidor.
  const { data: subscriptionRow } = await supabase
    .from("subscriptions")
    .select("status, past_due_since")
    .eq("tenant_id", membership.tenant.id)
    .maybeSingle();
  const billingGraceInput = { status: subscriptionRow?.status ?? null, pastDueSince: subscriptionRow?.past_due_since ?? null };
  const billingGraceStatus = computeBillingGraceStatus(billingGraceInput);
  const billingGraceDays = billingGraceDaysElapsed(billingGraceInput);

  // D18.4 §11 — mesmo princípio: uma checagem por request para cada
  // permission que algum item de `MAIN_NAV_ITEMS` declare (hoje só
  // `settings.view`, de "Histórico") — nunca decidido dentro do Sidebar
  // (Client Component). Um item sem `requiresPermission` nunca entra
  // nesta lista, então não gera nenhuma checagem extra.
  const requiredPermissions = [...new Set(MAIN_NAV_ITEMS.map((item) => item.requiresPermission).filter((p): p is string => Boolean(p)))];
  const permissionChecks = await Promise.all(
    requiredPermissions.map(async (permissionKey) => {
      const { data: allowed } = await supabase.rpc("has_permission", {
        p_tenant_id: membership.tenant.id,
        p_permission_key: permissionKey,
      });
      return allowed ? permissionKey : null;
    }),
  );
  const grantedPermissions = permissionChecks.filter((p): p is string => Boolean(p));

  // D14.1 — mesma ideia: uma leitura por request, aqui no layout (nunca
  // dentro do NotificationBell, que é client component e nunca cria
  // nem lê notificação diretamente do banco).
  const [notifications, unreadNotificationCount] = await Promise.all([
    listRecentNotifications(membership.tenant.id),
    getUnreadNotificationCount(membership.tenant.id),
  ]);

  return (
    <div className="min-h-dvh bg-background" data-panel>
      {/* PDV — comprovante e fechamento imprimem só o conteúdo da página. */}
      <div className="print:hidden">
        <Sidebar
          grantedPermissions={grantedPermissions}
          tenantName={membership.tenant.name}
          unlockedFeatures={Array.from(commercialContext.features)}
        />
        <Header
          notifications={notifications}
          unreadNotificationCount={unreadNotificationCount}
          userInitial={userInitial}
          userName={userName}
        />
      </div>
      <main className="px-margin-mobile pb-24 pt-24 md:ml-[260px] md:px-margin-desktop md:pb-12 print:m-0 print:p-0">
        <div className="mx-auto max-w-[1440px]">
          <div className="print:hidden">
            <BillingGraceBanner daysElapsed={billingGraceDays} status={billingGraceStatus} />
          </div>
          {children}
        </div>
      </main>
      <div className="print:hidden">
        <MobileBottomNav />
      </div>
    </div>
  );
}
