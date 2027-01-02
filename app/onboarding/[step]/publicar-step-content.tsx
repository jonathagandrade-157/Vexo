import { PublishStoreButton } from "@/components/onboarding/publish-store-button";
import { LivePreviewFrame } from "@/app/painel/aparencia/live-preview-frame";
import type { OnboardingTenant } from "@/features/onboarding/resolve-tenant";
import { isCheckoutMode } from "@/features/settings/checkout-schema";
import type { StorefrontTemplate } from "@/features/settings/appearance-schema";
import { getStorefrontBanners } from "@/features/storefront/banners";
import { getStorefrontCategories, getStorefrontListing } from "@/features/storefront/catalog";
import { getStorefrontPromotions } from "@/features/storefront/promotions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

interface AppearanceRow {
  logo_url: string | null;
  primary_color: string | null;
  secondary_color: string | null;
  storefront_template: string;
  checkout_mode: string;
}

/**
 * D12.2/D12.2.1/JON-275 — tela única "Publicar sua loja" (antes eram duas: "Revisar loja" e "Publicar"). Reaproveita o MESMO
 * mecanismo de preview ao vivo de `/painel/aparencia` (`LivePreviewFrame` + iframe isolado em `/painel-preview/aparencia`),
 * só muda a fonte dos dados. Funciona com zero produtos/categorias/promoções/banners (nenhuma etapa anterior é
 * pré-requisito): a storefront real lida com listas vazias, e um aviso explica por que a prévia pode parecer vazia.
 *
 * O botão fica ACIMA da prévia (a 360×800 a prévia ocupa a tela toda) e, ao publicar, leva direto ao cadastro do primeiro
 * produto quando a loja ainda não tem nenhum (`nextHref`, escolhido aqui no servidor), em vez do painel vazio.
 * `/painel-preview/aparencia` só exige uma membership ativa, nunca onboarding concluído.
 */
export async function PublicarStepContent({ tenant }: { tenant: OnboardingTenant }) {
  const supabase = await createSupabaseServerClient();

  const [{ data: appearance }, categories, products, promotions, banners, { count: productCount }] = await Promise.all([
    supabase
      .from("tenants")
      .select("logo_url, primary_color, secondary_color, storefront_template, checkout_mode")
      .eq("id", tenant.id)
      .maybeSingle<AppearanceRow>(),
    getStorefrontCategories(tenant.id),
    // Prévia: a primeira página da lista (24), como a loja abre.
    getStorefrontListing(tenant.id).then((listing) => listing.products),
    getStorefrontPromotions(tenant.id),
    getStorefrontBanners(tenant.id),
    supabase.from("products").select("id", { count: "exact", head: true }).eq("tenant_id", tenant.id),
  ]);
  const nextHref = (productCount ?? 0) > 0 ? "/painel" : "/painel/produtos/novo";
  const previewPayload = {
    tenant: {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      segment: tenant.segment,
      description: tenant.description,
      instagram_handle: tenant.instagram_handle,
      whatsapp_phone: tenant.whatsapp_phone,
      contact_email: tenant.contact_email,
      logo_url: appearance?.logo_url ?? null,
      primary_color: appearance?.primary_color ?? null,
      secondary_color: appearance?.secondary_color ?? null,
      storefront_template: (appearance?.storefront_template as StorefrontTemplate | undefined) ?? "commerce",
      checkout_mode: isCheckoutMode(appearance?.checkout_mode) ? appearance.checkout_mode : ("vexo" as const),
    },
    categories,
    products,
    promotions,
    banners,
  };

  return (
    <div className="flex flex-col gap-6">
      <PublishStoreButton nextHref={nextHref} />
      {products.length === 0 ? (
        <p className="rounded-lg border border-line bg-raised px-4 py-3 font-body text-body-sm text-fg-muted">
          Sua loja ainda não tem produtos: é normal a prévia abaixo aparecer vazia. Ao publicar, você cadastra o primeiro em
          seguida. O restante dos dados da loja (segmento, Instagram, WhatsApp e e-mail de contato) você completa depois, em
          Configurações.
        </p>
      ) : null}
      <div className="h-[520px] w-full overflow-hidden rounded-xl border border-line p-4">
        <LivePreviewFrame payload={previewPayload} publicStoreHref={`/loja/${tenant.slug}`} />
      </div>
    </div>
  );
}
