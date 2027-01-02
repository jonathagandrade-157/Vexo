import type { ReactNode } from "react";

import { storefrontTheme, type StorefrontStore } from "@/features/storefront/store-identity";
import { buildStoreThemeStyle } from "@/lib/color/store-theme";
import { StorefrontFooter } from "./storefront-footer";
import { StorefrontHeader } from "./storefront-header";

/**
 * Casca comum a TODAS as rotas da storefront (Home, carrinho, checkout,
 * confirmação de pedido — arquitetura §6 Etapa 6). Sprint 1 Fase B2: além
 * do cabeçalho/rodapé, agora também é o único ponto que aplica a
 * identidade visual do tenant — `logoUrl`/`primaryColor`/`secondaryColor`
 * viram CSS custom properties (`buildStoreThemeStyle`) escopadas a ESTE
 * `<div>`, nunca ao `:root`/layout raiz do app, então nunca vazam para
 * `/painel`/`/master` nem para a árvore de outra loja renderizada em
 * outra requisição. `storefrontTemplate` só troca a apresentação do
 * Header/Footer (§4/§5) — carrinho/checkout continuam a mesma lógica e o
 * mesmo conteúdo interno para qualquer template (Sprint 1 Fase B2 §11).
 */
export function StorefrontShell({
  store,
  cartCount = 0,
  searchQuery,
  notice,
  children,
}: {
  /**
   * JON-222 ordem visual 1 — obrigatório: a loja resolvida
   * (`storefrontStoreFromTenant`/`unconfiguredStorefrontStore`). Antes
   * eram várias props opcionais, e produto, checkout e pedido esqueciam
   * de passar logo, cores e modelo.
   */
  store: StorefrontStore;
  cartCount?: number;
  searchQuery?: string;
  /** Faixa logo abaixo do cabeçalho (ex.: cupom guardado pelo link). Montada pela página, no servidor. */
  notice?: ReactNode;
  children: ReactNode;
}) {
  const theme = storefrontTheme(store.template);
  return (
    // Âncoras (#produtos, #categorias, #promocoes, coleções) param abaixo do cabeçalho fixo no topo, não atrás dele:
    // 69 px; no Mercado e na Tecnologia, abaixo de 640 px, 125 px (a busca fica numa linha dentro do cabeçalho).
    <div
      className={`flex min-h-dvh flex-col bg-background text-on-background ${
        store.template === "mercado" || store.template === "tecnologia" ? "[&_[id]]:scroll-mt-36 sm:[&_[id]]:scroll-mt-24" : "[&_[id]]:scroll-mt-24"
      }`}
      data-storefront=""
      data-storefront-template={store.template}
      data-theme={theme}
      style={buildStoreThemeStyle(store.primaryColor, store.secondaryColor, theme)}
    >
      <StorefrontHeader
        cartCount={cartCount}
        logoUrl={store.logoUrl}
        searchQuery={searchQuery}
        showCategories={store.hasCategories}
        showPromotions={store.hasPromotions}
        storeName={store.name}
        storeSlug={store.slug}
        variant={store.template}
      />
      {notice}
      {/* Sem recuo fixo: o cabeçalho é sticky e já reserva a própria altura. */}
      <main className="flex-1">{children}</main>
      <StorefrontFooter
        contactEmail={store.footer.contactEmail}
        description={store.footer.description}
        instagramHandle={store.footer.instagramHandle}
        myOrdersHref={store.myOrdersHref}
        name={store.name}
        variant={store.template}
        whatsappPhone={store.footer.whatsappPhone}
      />
    </div>
  );
}
