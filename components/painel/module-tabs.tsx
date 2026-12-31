import Link from "next/link";

import { getNavAccess } from "@/features/painel/nav-access";
import { isItemVisible } from "@/features/painel/nav-model";
import { getCurrentMembership } from "@/features/painel/current-tenant";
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

  return (
    <nav aria-label={label ?? "Seções do módulo"} className="flex gap-1 overflow-x-auto border-b border-line" data-testid="module-tabs">
      {tabs.map((tab) => {
        const current = tab.key === active;
        const count = counts?.[tab.key];
        return (
          <Link
            aria-current={current ? "page" : undefined}
            className={
              current
                ? "flex min-h-11 shrink-0 items-center gap-2 border-b-2 border-fg px-4 font-label text-label-md text-fg"
                : "flex min-h-11 shrink-0 items-center gap-2 border-b-2 border-transparent px-4 font-label text-label-md text-fg-muted transition-colors hover:text-fg"
            }
            href={tab.href}
            key={tab.key}
          >
            {tab.label}
            {count === undefined ? null : (
              <span className="rounded-full bg-raised px-2 font-label text-label-sm tabular-nums text-fg-muted">{count}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
