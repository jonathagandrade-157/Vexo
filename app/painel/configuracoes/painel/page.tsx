import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { MenuFormatSelector } from "@/components/painel/menu-formats/menu-format-selector";
import { getMenuFormat } from "@/features/painel/menu-format-server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Aparência do painel — Only Seller",
};

/**
 * Configurações → Aparência do painel (JON-266 F2): cada pessoa escolhe o formato do próprio menu (A, B ou C).
 * Nada aqui muda a loja nem o que as outras pessoas veem, então não exige permissão além de estar logada; o
 * layout do painel já garante sessão e loja. A escolha fica em cookie + localStorage (sem coluna no banco).
 */
export default async function PanelAppearancePage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const current = await getMenuFormat(user.id);

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Aparência do painel</h1>
        <p className="mt-2 font-body text-body-sm text-on-surface-variant">
          Escolha como o menu aparece no computador. Os três mostram as mesmas telas e respeitam as mesmas permissões; só muda o desenho.
        </p>
      </div>
      <MenuFormatSelector current={current} userId={user.id} />
    </div>
  );
}
