"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { StoreMark, ViewStoreLink } from "../store-brand";
import { Icon } from "@/components/ui/icon";
import { findActiveItem } from "@/features/painel/nav-model";
import { railModel, type RailEntry } from "@/features/painel/menu-format-models";
import { storeHomeLabel, type StoreBrand } from "@/features/painel/store-brand-model";
import type { NavItem } from "../nav-items";
import { LogoutButton } from "../logout-button";
import { openPanelSearch } from "../panel-search-events";

const ROW = "flex min-h-10 items-center gap-3 rounded-field px-3 py-2 font-label text-label-md transition-colors duration-(--dur-state)";

/**
 * Menu B (JON-266 F2): trilho de ícones de ~84 px + submenu de 224 px com os itens do grupo da página atual e
 * contadores ("precisa de você"). No Início o submenu mostra todos os grupos. Só desenha o modelo de
 * `features/painel/menu-format-models.ts`; destinos e permissões são os mesmos dos outros formatos.
 * Este arquivo só é baixado quando a pessoa escolhe o formato B.
 */
export function MenuRail({
  brand,
  grantedPermissions,
  counters,
}: {
  brand: StoreBrand;
  grantedPermissions: string[];
  counters: Record<string, number>;
}) {
  const pathname = usePathname();
  const active = findActiveItem(pathname);
  const model = railModel(new Set(grantedPermissions), active?.group?.key ?? null);
  const currentKey = active?.group?.key ?? "home";

  const railLink = (entry: RailEntry) => {
    const current = entry.key === currentKey;
    return (
      <Link
        aria-current={current ? "page" : undefined}
        className={`flex w-[4.75rem] flex-col items-center gap-1 rounded-field px-0.5 py-2 text-center transition-colors duration-(--dur-state) ${current ? "bg-nav-active-bg text-nav-active-fg" : "text-fg-muted hover:bg-raised hover:text-fg"}`}
        data-testid={`rail-${entry.key}`}
        href={entry.href}
      >
        <Icon name={entry.icon} size={20} />
        <span aria-hidden="true" className={`font-label text-label-sm leading-tight ${current ? "font-semibold" : "font-medium"}`}>
          {entry.railLabel}
        </span>
        <span className="sr-only">{entry.label}</span>
      </Link>
    );
  };

  const itemLink = (item: NavItem) => {
    const current = active?.item.href === item.href;
    const count = counters[item.href];
    return (
      <Link
        aria-current={current ? "page" : undefined}
        className={`${ROW} ${current ? "bg-nav-active-bg font-semibold text-nav-active-fg" : "font-medium text-fg-muted hover:bg-raised hover:text-fg"}`}
        href={item.href}
      >
        <span className="flex-1">{item.label}</span>
        {count ? (
          <span aria-label={`${count} pendente${count > 1 ? "s" : ""}`} className="rounded-full bg-raised px-2 font-label text-label-sm font-semibold tabular-nums text-fg" data-testid="menu-counter">
            {count > 99 ? "99+" : count}
          </span>
        ) : null}
      </Link>
    );
  };

  return (
    <nav aria-label="Menu do painel" className="fixed left-0 top-0 hidden h-screen md:flex" data-testid="panel-menu-b">
      <div className="flex w-[5.25rem] flex-col items-center gap-1 border-r border-line bg-sidebar py-4">
        <Link aria-label={storeHomeLabel(brand.name)} className="mb-3 inline-flex" href="/painel">
          <StoreMark brand={brand} size={40} />
        </Link>
        <ul className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto">
          {model.rail.map((entry) => (
            <li key={entry.key}>{railLink(entry)}</li>
          ))}
        </ul>
      </div>
      <div className="flex w-56 flex-col border-r border-line bg-sidebar py-4">
        <div className="px-gutter" data-testid="store-brand">
          <p className="truncate font-headline text-body-md font-semibold text-fg" data-testid="store-brand-name" title={brand.name}>
            {brand.name}
          </p>
          <ViewStoreLink brand={brand} />
        </div>
        <div className="mt-2 px-unit">
          <button
            className="flex min-h-10 w-full items-center gap-3 rounded-field border border-line bg-field px-3 py-2 text-left font-label text-label-md text-fg-muted transition-colors duration-(--dur-state) hover:border-fg-muted hover:text-fg"
            data-testid="panel-search-trigger"
            onClick={openPanelSearch}
            type="button"
          >
            <Icon name="search" size={16} />
            <span className="flex-1">Buscar tudo</span>
            <kbd className="rounded-field border border-line px-1.5 font-label text-label-sm">Ctrl K</kbd>
          </button>
        </div>
        <h2 className="mt-4 px-gutter font-headline text-title-md font-semibold text-fg">{model.panelTitle}</h2>
        <div className="mt-2 min-h-0 flex-1 overflow-y-auto px-unit">
          {model.sections.map((section) => (
            <section aria-label={section.label ?? model.panelTitle} className="mb-3" key={section.label ?? "ativo"}>
              {section.label ? <h3 className="mb-1 mt-2 px-3 font-label text-label-md font-semibold text-fg">{section.label}</h3> : null}
              <ul className="space-y-1">
                {section.items.map((item) => (
                  <li key={item.href}>{itemLink(item)}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <div className="mt-auto border-t border-line px-unit pt-2">
          <LogoutButton variant="nav" />
        </div>
      </div>
    </nav>
  );
}
