import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { MenuFormatSelector } from "@/components/painel/menu-formats/menu-format-selector";
import { AccentSelector } from "@/components/theme/accent-selector";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getMenuFormat } from "@/features/painel/menu-format-server";
import { getStoreBrand } from "@/features/painel/store-brand";
import { getAccentChoice, getBgTint } from "@/features/theme/accent-server";
import { isSoftBackgroundAllowed } from "@/features/theme/bg-tint-access";
import { getPlatformDefaultAccent } from "@/features/theme/platform-accent";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Aparência do painel",
};

/**
 * Configurações → Aparência do painel (JON-266 F2 e J-1): cada pessoa escolhe o formato do próprio menu (A, B ou C) e a
 * cor de destaque do painel (paleta pronta ou as cores da loja).
 * Nada aqui muda a loja nem o que as outras pessoas veem, então não exige permissão além de estar logada; o
 * layout do painel já garante sessão e loja. A escolha fica em cookie + localStorage (sem coluna no banco).
 */
export default async function PanelAppearancePage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const membership = await getCurrentMembership();
  const brand = membership ? await getStoreBrand(membership.tenant.id, membership.tenant.name, membership.tenant.slug) : null;
  const storeColor = brand?.primaryColor ?? null;
  const [current, accent, platformDefault] = await Promise.all([getMenuFormat(user.id), getAccentChoice("painel", user.id, storeColor), getPlatformDefaultAccent("painel")]);
  const tintAllowed = membership ? await isSoftBackgroundAllowed(membership.tenant.id) : false;
  const bgTint = await getBgTint("painel", user.id, tintAllowed);

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Aparência do painel</h1>
        <p className="mt-2 font-body text-body-sm text-on-surface-variant">
          Escolha a cor de destaque e como o menu aparece no computador. Tudo vale só para você e não muda o que as outras pessoas veem.
        </p>
      </div>
      <AccentSelector area="painel" current={accent} currentTint={bgTint} platformDefault={platformDefault} storeColor={storeColor} tintAllowed={tintAllowed} userId={user.id} />
      <section aria-labelledby="menu-format-heading" className="flex flex-col gap-4">
        <div>
          <h2 className="font-headline text-headline-sm text-on-surface" id="menu-format-heading">
            Formato do menu
          </h2>
          <p className="mt-1 font-body text-body-sm text-on-surface-variant">
            Os três mostram as mesmas telas e respeitam as mesmas permissões; só muda o desenho.
          </p>
        </div>
        <MenuFormatSelector current={current} userId={user.id} />
      </section>
    </div>
  );
}
