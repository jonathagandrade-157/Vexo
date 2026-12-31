import { getNavAccess } from "@/features/painel/nav-access";
import { isItemVisible } from "@/features/painel/nav-model";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { TabsNav } from "./tabs-nav";
import { ALL_NAV_ITEMS, MODULE_TABS, type ModuleTabsKey } from "./nav-items";

/**
 * Abas dentro de um módulo (JON-266 F), no padrão que nasceu em
 * `catalog-tabs.tsx` e agora serve todos os módulos. As abas saem de
 * `MODULE_TABS` (mesma árvore do menu) e cada uma só aparece se o usuário
 * puder ver o destino dela (mesma permissão do item do menu). `counts` é
 * opcional: a página passa o número que quiser mostrar ao lado do rótulo.
 */
export async function ModuleTabs({
  set,
  active,
  counts,
  label,
}: {
  set: ModuleTabsKey;
  active: string;
  counts?: Record<string, number | undefined>;
  label?: string;
}) {
  const membership = await getCurrentMembership();
  const granted = new Set(membership ? (await getNavAccess(membership.tenant.id)).granted : []);
  const tabs = MODULE_TABS[set].filter((tab) => {
    const item = ALL_NAV_ITEMS.find((i) => i.href === tab.href);
    return !item || isItemVisible(item, granted);
  });
  if (tabs.length < 2) return null;

  return <TabsNav active={active} label={label ?? "Seções do módulo"} tabs={tabs.map((tab) => ({ ...tab, count: counts?.[tab.key] }))} />;
}
