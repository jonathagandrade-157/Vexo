"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { Icon } from "@/components/ui/icon";
import { LazyBottomSheet, preloadBottomSheet } from "@/components/ui/lazy-bottom-sheet";
import { findActiveItem, groupEntryHref, isItemVisible, visibleGroups, type VisibleGroup } from "@/features/painel/nav-model";
import { HOME_ITEM, NAV_GROUPS, type NavItem } from "./nav-items";
import { LogoutButton } from "./logout-button";
import { openPanelSearch } from "./panel-search-events";

const TAB = "flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-1";

/**
 * Barra inferior do celular (JON-266 F): Início, Vendas, Catálogo, PDV (em
 * destaque) e Mais. Todos os destinos vêm da árvore de `nav-items`; Vendas e
 * Catálogo levam ao primeiro submódulo que o usuário pode ver, o PDV some para
 * quem não tem `pos.operate`, e "Mais" abre uma gaveta (vaul, sob demanda) com
 * todos os grupos e a busca.
 */
export function MobileBottomNav({ grantedPermissions }: { grantedPermissions: string[] }) {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const granted = new Set(grantedPermissions);
  const groups = visibleGroups(granted);
  const active = findActiveItem(pathname);
  const pdv = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.href === "/painel/pdv")!;
  const showPdv = isItemVisible(pdv, granted);

  const groupTab = (key: "vendas" | "catalogo", icon: string) => {
    const group = groups.find((g) => g.key === key);
    if (!group) return null;
    const current = active?.group?.key === key && active.item.href !== pdv.href;
    return (
      <Link aria-current={current ? "page" : undefined} className={`${TAB} ${current ? "text-accent-fg" : "text-fg-muted"}`} href={groupEntryHref(group)}>
        <Icon name={icon} size={20} />
        <span className={`font-label text-label-sm ${current ? "font-semibold" : "font-medium"}`}>{group.label}</span>
      </Link>
    );
  };

  const homeCurrent = pathname === HOME_ITEM.href;
  const moreCurrent = Boolean(active?.group) && !["vendas", "catalogo"].includes(active!.group!.key) && active!.item.href !== pdv.href;

  return (
    <>
      <nav aria-label="Menu do celular" className="fixed bottom-0 z-50 flex h-16 w-full items-center surface-glass border-t border-line px-2 md:hidden" data-testid="panel-mobile-nav">
        <Link aria-current={homeCurrent ? "page" : undefined} className={`${TAB} ${homeCurrent ? "text-accent-fg" : "text-fg-muted"}`} href={HOME_ITEM.href}>
          <Icon name={HOME_ITEM.icon} size={20} />
          <span className={`font-label text-label-sm ${homeCurrent ? "font-semibold" : "font-medium"}`}>{HOME_ITEM.label}</span>
        </Link>
        {groupTab("vendas", "shopping_cart")}
        {groupTab("catalogo", "inventory_2")}
        {showPdv ? (
          <Link aria-current={active?.item.href === pdv.href ? "page" : undefined} className={`${TAB} text-fg`} data-testid="mobile-nav-pdv" href={pdv.href}>
            <span className="-mt-4 flex h-9 w-12 items-center justify-center rounded-full bg-accent text-on-accent">
              <Icon name="point_of_sale" size={20} />
            </span>
            <span className="font-label text-label-sm font-semibold">PDV</span>
          </Link>
        ) : null}
        <button
          aria-expanded={moreOpen}
          aria-haspopup="dialog"
          className={`${TAB} ${moreCurrent || moreOpen ? "text-accent-fg" : "text-fg-muted"}`}
          data-testid="mobile-nav-more"
          onClick={() => setMoreOpen(true)}
          onFocus={preloadBottomSheet}
          onPointerEnter={preloadBottomSheet}
          type="button"
        >
          <Icon name="menu" size={20} />
          <span className="font-label text-label-sm font-medium">Mais</span>
        </button>
      </nav>
      <LazyBottomSheet description="Todos os módulos da loja." onOpenChange={setMoreOpen} open={moreOpen} title="Menu">
        <MoreMenu activeHref={active?.item.href ?? null} groups={groups} onNavigate={() => setMoreOpen(false)} />
      </LazyBottomSheet>
    </>
  );
}

function MoreMenu({ groups, activeHref, onNavigate }: { groups: VisibleGroup[]; activeHref: string | null; onNavigate: () => void }) {
  const row = (item: NavItem) => (
    <Link
      aria-current={activeHref === item.href ? "page" : undefined}
      className={`flex min-h-11 items-center gap-3 rounded-field px-3 py-2 font-label text-label-md ${
        activeHref === item.href ? "bg-nav-active-bg font-semibold text-nav-active-fg" : "text-fg"
      }`}
      href={item.href}
      onClick={onNavigate}
    >
      <Icon name={item.icon} size={18} />
      {item.label}
    </Link>
  );
  return (
    <div className="flex flex-col gap-4 pb-2">
      <button
        className="flex min-h-11 items-center gap-3 rounded-field border border-line bg-field px-3 py-2 text-left font-label text-label-md text-fg-muted"
        onClick={() => {
          onNavigate();
          // Espera a gaveta soltar o foco antes de abrir a busca.
          window.setTimeout(openPanelSearch, 200);
        }}
        type="button"
      >
        <Icon name="search" size={18} />
        Buscar tudo
      </button>
      {groups.map((group) => (
        <section aria-label={group.label} key={group.key}>
          <h3 className="mb-1 flex items-center gap-2 px-3 font-label text-label-sm text-fg-muted">
            <Icon name={group.icon} size={14} />
            {group.label}
          </h3>
          <ul>
            {group.items.map((item) => (
              <li key={item.href}>{row(item)}</li>
            ))}
          </ul>
        </section>
      ))}
      <div className="border-t border-line pt-2">
        <LogoutButton variant="nav" />
      </div>
    </div>
  );
}
