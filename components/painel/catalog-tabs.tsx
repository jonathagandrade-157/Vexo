import { ModuleTabs } from "./module-tabs";

/** Abas Produtos/Categorias: casca fina sobre `ModuleTabs` (JON-266 F), mantida para não mexer nas duas páginas à toa. */
export function CatalogTabs({ active }: { active: "produtos" | "categorias" }) {
  return <ModuleTabs active={active} set="catalogo" />;
}
