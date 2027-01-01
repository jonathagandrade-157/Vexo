import { isHexColor, renderStoreAccentCss, type AccentChoice } from "@/features/theme/accent";

/**
 * "Usar as cores da minha loja": a paleta é calculada a partir de `tenants.primary_color`, então as variáveis saem
 * numa regra CSS do próprio servidor (só números derivados de um `#RRGGBB` validado, nunca texto livre). As paletas
 * prontas já estão em `app/globals.css` e não precisam disto.
 */
export function AccentStyle({ choice, storeColor }: { choice: AccentChoice; storeColor: string | null }) {
  if (choice !== "store" || !isHexColor(storeColor)) return null;
  return <style data-testid="accent-store-style" dangerouslySetInnerHTML={{ __html: renderStoreAccentCss(storeColor) }} />;
}
