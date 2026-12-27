import type { StorefrontTemplate } from "@/features/settings/appearance-schema";
import type { StorefrontThemeMode } from "@/lib/color/store-theme";

/**
 * JON-222 ordem visual 1 — a identidade da loja pública num lugar só.
 *
 * Antes o `StorefrontShell` recebia logo, cores e modelo como props
 * opcionais e fixava `data-theme="dark"`. As homes de 4 modelos pintam
 * fundo branco por conta própria; produto, carrinho, checkout e pedido
 * usam os tokens do tema e saíam escuros, sem logo, cores nem modelo (só
 * os estados vazios passavam). Agora o shell exige a loja resolvida
 * (`StorefrontStore`), e o tema sai do modelo aqui, numa função só.
 */

/** Fundo real de cada home (components/storefront/templates/*\/home.tsx): claro em todos, menos o fashion (neutral-950). */
export const STOREFRONT_THEME_BY_TEMPLATE: Record<StorefrontTemplate, StorefrontThemeMode> = {
  commerce: "light",
  editorial: "light",
  minimal: "light",
  premium: "light",
  fashion: "dark",
  mercado: "light",
  tecnologia: "light",
  beleza: "light",
};

export function storefrontTheme(template: StorefrontTemplate): StorefrontThemeMode {
  return STOREFRONT_THEME_BY_TEMPLATE[template] ?? "light";
}

export interface StorefrontFooterData {
  description: string | null;
  instagramHandle: string | null;
  whatsappPhone: string | null;
  contactEmail: string | null;
}

/** O que o shell precisa da loja. Sempre montado por `storefrontStoreFromTenant` ou `unconfiguredStorefrontStore`. */
export interface StorefrontStore {
  name: string;
  slug: string;
  logoUrl: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  template: StorefrontTemplate;
  footer: StorefrontFooterData;
  /**
   * A loja tem categoria ativa. Sem categoria a Home não tem a seção
   * `#categorias`, então o menu também não oferece o link (obrigatório
   * para que nenhuma página esqueça de informar).
   */
  hasCategories: boolean;
  /** Sem promoção ativa, o link "Promoções" sai do cabeçalho (JON-222 visual 4). */
  hasPromotions: boolean;
  /** Link "Meus pedidos" do rodapé; null quando o envio de e-mail não está configurado (ou na prévia do painel). */
  myOrdersHref: string | null;
}

export interface StorefrontTenantIdentity {
  name: string;
  slug: string;
  description: string | null;
  instagram_handle: string | null;
  whatsapp_phone: string | null;
  contact_email: string | null;
  logo_url: string | null;
  primary_color: string | null;
  secondary_color: string | null;
  storefront_template: StorefrontTemplate;
}

/** `myOrders`: só as páginas da loja (servidor) informam, com `isBuyerOrdersEnabled()`; a prévia do painel não. */
export function storefrontStoreFromTenant(
  tenant: StorefrontTenantIdentity,
  hasCategories: boolean,
  hasPromotions: boolean,
  options: { myOrders?: boolean } = {},
): StorefrontStore {
  return {
    name: tenant.name,
    slug: tenant.slug,
    logoUrl: tenant.logo_url,
    primaryColor: tenant.primary_color,
    secondaryColor: tenant.secondary_color,
    template: tenant.storefront_template,
    footer: {
      description: tenant.description,
      instagramHandle: tenant.instagram_handle,
      whatsappPhone: tenant.whatsapp_phone,
      contactEmail: tenant.contact_email,
    },
    hasCategories,
    hasPromotions,
    myOrdersHref: options.myOrders ? `/loja/${encodeURIComponent(tenant.slug)}/meus-pedidos` : null,
  };
}

/** Loja ainda em configuração: só nome e slug são públicos; o resto fica no padrão (modelo commerce, tema claro). */
export function unconfiguredStorefrontStore(name: string, slug: string): StorefrontStore {
  return {
    name,
    slug,
    logoUrl: null,
    primaryColor: null,
    secondaryColor: null,
    template: "commerce",
    footer: { description: null, instagramHandle: null, whatsappPhone: null, contactEmail: null },
    hasCategories: false,
    hasPromotions: false,
    myOrdersHref: null,
  };
}
