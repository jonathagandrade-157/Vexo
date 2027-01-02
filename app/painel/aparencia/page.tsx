import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getCurrentMembership } from "@/features/painel/current-tenant";
import type { StorefrontTemplate } from "@/features/settings/appearance-schema";
import type { StaffBanner } from "@/features/settings/banner-schema";
import { getStorefrontBanners } from "@/features/storefront/banners";
import { getStorefrontCategories, getStorefrontListing } from "@/features/storefront/catalog";
import { getStorefrontPromotions } from "@/features/storefront/promotions";
import { isLogoColorSuggestionAllowed } from "@/features/theme/bg-tint-access";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { AppearanceEditor } from "./appearance-editor";
import { Icon } from "@/components/ui/icon";
import { ModuleTabs } from "@/components/painel/module-tabs";

export const metadata: Metadata = { title: "Aparência" };

interface AppearanceRow {
  logo_url: string | null;
  primary_color: string | null;
  secondary_color: string | null;
  storefront_template: string;
}

/**
 * Sprint 1 — Fase B3. Substitui `/painel/configuracoes/aparencia` como
 * área principal do painel (nav própria, `components/painel/nav-items.ts`)
 * — a rota antiga vira um redirect (§15: "nenhuma rota existente deve
 * ficar morta"). Mesmo gate (`settings.update`) e mesma leitura das 4
 * colunas de aparência da Fase A; a novidade é buscar também o catálogo
 * REAL do tenant (mesmas funções cacheadas que a loja pública usa —
 * `features/storefront/catalog.ts`/`promotions.ts`) para alimentar o
 * preview ao vivo com os mesmos componentes da storefront, em vez de um
 * preview mockado à parte (§9/§10).
 */
export default async function AparenciaPage() {
  const supabase = await createSupabaseServerClient();

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const [{ data: canEdit }, { data: appearance }, categories, products, promotions, banners, { data: staffBannersData }] =
    await Promise.all([
      supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "settings.update" }),
      supabase
        .from("tenants")
        .select("logo_url, primary_color, secondary_color, storefront_template")
        .eq("id", tenant.id)
        .maybeSingle<AppearanceRow>(),
      getStorefrontCategories(tenant.id),
      // Prévia: a primeira página da lista (24), como a loja abre.
      getStorefrontListing(tenant.id).then((listing) => listing.products),
      getStorefrontPromotions(tenant.id),
      // Preview: mesma query pública que a loja real usa — só banners
      // ativos (mesmo princípio de categorias/produtos/promoções).
      getStorefrontBanners(tenant.id),
      // Gerenciamento (BannerManager): TODOS os banners do tenant,
      // qualquer status — o lojista precisa ver/reativar os inativos.
      supabase
        .from("storefront_banners")
        .select("id, image_path, title, link_url, status, sort_order")
        .eq("tenant_id", tenant.id)
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: true }),
    ]);
  const staffBanners = (staffBannersData ?? []) as StaffBanner[];
  const logoColorAllowed = await isLogoColorSuggestionAllowed(tenant.id);

  return (
    <div className="mx-auto flex max-w-[1600px] flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-headline text-headline-md text-on-surface">Aparência</h1>
          <p className="mt-2 font-body text-body-sm text-on-surface-variant">
            Personalize como sua loja é apresentada aos clientes e veja o resultado em tempo real.
          </p>
        </div>
        {/*
          Sprint 1 — Fase B3 — ajuste final §5/§6. URL construída só a
          partir do slug do tenant autenticado (nunca de entrada do
          usuário) — sempre a mesma storefront pública real, nunca um
          preview. `target="_blank"` + `rel="noopener noreferrer"`: a aba
          nova nunca ganha acesso a `window.opener` do painel.
        */}
        <a
          className="flex shrink-0 items-center gap-2 rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container transition-colors hover:bg-primary-container/90"
          href={`/loja/${tenant.slug}`}
          rel="noopener noreferrer"
          target="_blank"
        >
          <Icon name="visibility" size={20} />
          Ver loja pública
          <Icon name="open_in_new" size={18} />
        </a>
      </div>
      <ModuleTabs active="aparencia" set="lojaVirtual" />

      <AppearanceEditor
        banners={banners}
        canEdit={Boolean(canEdit)}
        categories={categories}
        initialLogoPath={appearance?.logo_url ?? null}
        initialPrimaryColor={appearance?.primary_color ?? null}
        initialSecondaryColor={appearance?.secondary_color ?? null}
        initialTemplate={(appearance?.storefront_template as StorefrontTemplate | undefined) ?? "commerce"}
        logoColorAllowed={logoColorAllowed}
        products={products}
        promotions={promotions}
        staffBanners={staffBanners}
        tenant={{
          id: tenant.id,
          slug: tenant.slug,
          name: tenant.name,
          segment: tenant.segment,
          description: tenant.description,
          instagramHandle: tenant.instagram_handle,
          whatsappPhone: tenant.whatsapp_phone,
          contactEmail: tenant.contact_email,
        }}
      />
    </div>
  );
}
