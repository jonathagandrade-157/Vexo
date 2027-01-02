import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { BillingGraceBanner } from "@/components/painel/billing-grace-banner";
import { BlockedStore } from "@/components/painel/blocked-store";
import { Header } from "@/components/painel/header";
import { MenuFormatSwitch } from "@/components/painel/menu-formats/menu-format-switch";
import { MenuFormatSync } from "@/components/painel/menu-formats/menu-format-sync";
import { MobileBottomNav } from "@/components/painel/mobile-bottom-nav";
import { PanelBreadcrumb } from "@/components/painel/panel-breadcrumb";
import { PanelSearch } from "@/components/painel/panel-search";
import { Sidebar } from "@/components/painel/sidebar";
import { AccentStyle } from "@/components/theme/accent-style";
import { AccentSync } from "@/components/theme/accent-sync";
import { menuCounters } from "@/features/painel/menu-format-models";
import { getMenuFormat } from "@/features/painel/menu-format-server";
import { getNavAccess } from "@/features/painel/nav-access";
import { getStoreBrand } from "@/features/painel/store-brand";
import { getAccentChoice, getBgTint } from "@/features/theme/accent-server";
import { isSoftBackgroundAllowed } from "@/features/theme/bg-tint-access";
import { getPanelTasks } from "@/features/painel/panel-tasks";
import { billingGraceDaysElapsed, computeBillingGraceStatus } from "@/features/billing/grace-status";
import { getMfaGate } from "@/features/mfa/state";
import { getBlockedTenantStatus } from "@/features/onboarding/resolve-tenant";
import { getUnreadNotificationCount, listRecentNotifications } from "@/features/notifications/data";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { Icon } from "@/components/ui/icon";
import { ToasterLoader } from "@/components/ui/toaster-loader";

/**
 * F-marca — título da aba: "Pedidos · {nome da loja}". Cada página define só o próprio nome (`title: "Pedidos"`) e o
 * modelo daqui acrescenta a loja; a Only Seller não aparece no painel do lojista. Leitura deduplicada por request
 * (`getCurrentMembership` usa `cache()`); sem loja resolvida (login, sem acesso) cai no título neutro "Painel".
 */
export async function generateMetadata(): Promise<Metadata> {
  const membership = await getCurrentMembership();
  const name = membership?.tenant.name.trim();
  if (!name) return { title: { template: "%s · Painel", default: "Painel" } };
  return { title: { template: `%s · ${name}`, default: name } };
}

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

  // K2 — 2FA opcional do lojista: quem ativou digita o código nesta sessão antes de ver qualquer tela do painel.
  if ((await getMfaGate("merchant")) === "verify") redirect("/2fa/verificar");

  const membership = await getCurrentMembership();
  if (!membership) {
    const blockedStatus = await getBlockedTenantStatus(supabase);
    if (blockedStatus) return <BlockedStore status={blockedStatus} />;
    redirect("/sem-loja");
  }

  if (membership.tenant.onboarding_completed_at === null) {
    if (membership.roleKey === "OWNER") redirect("/onboarding");

    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-margin-mobile text-center md:p-margin-desktop">
        <Icon name="hourglass_top" size={40} className="text-on-surface-variant" />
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

  // Etapa 16 §4/§12 + D18.4 §11 — UMA leitura por request das permissões e features que a árvore de
  // `nav-items` (JON-266 F) usa: reaproveitada pelo menu, pela barra do celular, pela busca e pelas abas
  // (cache() por request, mesmo padrão de getCurrentMembership). Nunca decidido dentro de Client Component.
  const { granted: grantedPermissions, unlockedFeatures } = await getNavAccess(membership.tenant.id);

  // JON-17 — uma leitura por request, só para exibir o aviso/bloqueio de carência (a autoridade real de
  // bloqueio de escrita continua em cada Server Action, via checkBillingWriteAccess). Ausência de linha em
  // subscriptions (tenant só em trial_records) é sempre "ok", igual à mesma checagem no servidor.
  const { data: subscriptionRow } = await supabase
    .from("subscriptions")
    .select("status, past_due_since")
    .eq("tenant_id", membership.tenant.id)
    .maybeSingle();
  const billingGraceInput = { status: subscriptionRow?.status ?? null, pastDueSince: subscriptionRow?.past_due_since ?? null };
  const billingGraceStatus = computeBillingGraceStatus(billingGraceInput);
  const billingGraceDays = billingGraceDaysElapsed(billingGraceInput);

  // D14.1 — mesma ideia: uma leitura por request, aqui no layout (nunca
  // dentro do NotificationBell, que é client component e nunca cria
  // nem lê notificação diretamente do banco).
  const [notifications, unreadNotificationCount] = await Promise.all([
    listRecentNotifications(membership.tenant.id),
    getUnreadNotificationCount(membership.tenant.id),
  ]);

  // JON-266 F2 — formato do menu desta pessoa (A padrão). Só o formato escolhido é renderizado, e os formatos B e C
  // entram por `dynamic` dentro de MenuFormatSwitch: quem usa A não baixa o JS deles. O B lê os contadores do "Precisa de você".
  const [menuFormat, brand] = await Promise.all([getMenuFormat(user.id), getStoreBrand(membership.tenant.id, membership.tenant.name, membership.tenant.slug)]);
  // JON-266 J — paleta de destaque desta pessoa, lida do cookie no servidor (primeiro quadro já na cor certa).
  const accent = await getAccentChoice("painel", user.id, brand.primaryColor);
  // J-3 — fundo com toque leve: recurso do plano (o MASTER liga/desliga); sem a chave, sempre neutro.
  const tintAllowed = await isSoftBackgroundAllowed(membership.tenant.id);
  const bgTint = await getBgTint("painel", user.id, tintAllowed);
  let menu: ReactNode;
  if (menuFormat === "b") {
    const counters = menuCounters(await getPanelTasks(membership.tenant.id, membership.tenant.status === "active"));
    menu = <MenuFormatSwitch brand={brand} counters={counters} format="b" grantedPermissions={grantedPermissions} />;
  } else if (menuFormat === "c") {
    menu = (
      <MenuFormatSwitch
        brand={brand}
        format="c"
        grantedPermissions={grantedPermissions}
        notifications={notifications}
        unreadNotificationCount={unreadNotificationCount}
        userInitial={userInitial}
        userName={userName}
      />
    );
  } else {
    menu = <Sidebar brand={brand} grantedPermissions={grantedPermissions} unlockedFeatures={unlockedFeatures} />;
  }
  // Margem do conteúdo no computador: A 256 px, B 84 + 224 px, C sem coluna lateral (a barra do topo tem duas linhas).
  const mainOffset = { a: "md:ml-64", b: "md:ml-[19.25rem]", c: "md:ml-0 md:pt-[7.5rem]" }[menuFormat];

  return (
    <div className="min-h-dvh bg-background" data-accent={accent} data-accent-root data-bg-tint={bgTint} data-panel data-menu-format={menuFormat}>
      <AccentStyle choice={accent} storeColor={brand.primaryColor} />
      {/* PDV — comprovante e fechamento imprimem só o conteúdo da página. */}
      <div className="print:hidden">
        {menu}
        <Header
          brand={brand}
          format={menuFormat}
          notifications={notifications}
          unreadNotificationCount={unreadNotificationCount}
          userInitial={userInitial}
          userName={userName}
        />
        <MenuFormatSync current={menuFormat} userId={user.id} />
        <AccentSync area="painel" current={accent} storeColor={brand.primaryColor} tint={bgTint} tintAllowed={tintAllowed} userId={user.id} />
      </div>
      <main className={`px-margin-mobile pb-24 pt-24 ${mainOffset} md:px-margin-desktop md:pb-12 print:m-0 print:p-0`}>
        <div className="mx-auto max-w-[1440px]">
          <div className="print:hidden">
            <BillingGraceBanner daysElapsed={billingGraceDays} status={billingGraceStatus} />
          </div>
          <PanelBreadcrumb />
          {children}
        </div>
      </main>
      <div className="print:hidden">
        <MobileBottomNav grantedPermissions={grantedPermissions} />
        <PanelSearch grantedPermissions={grantedPermissions} />
        <ToasterLoader />
      </div>
    </div>
  );
}
