"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { StoreMark } from "../store-brand";
import { Icon } from "@/components/ui/icon";
import { ThemeSwitcher } from "@/components/ui/theme-switcher";
import { findActiveItem } from "@/features/painel/nav-model";
import { storeHomeLabel, type StoreBrand } from "@/features/painel/store-brand-model";
import { topBarModel, type RailEntry } from "@/features/painel/menu-format-models";
import { NotificationBell } from "../notification-bell";
import type { NotificationRow } from "@/features/notifications/schema";
import { LogoutButton } from "../logout-button";
import { openPanelSearch } from "../panel-search-events";

const WIDE_QUERY = "(min-width: 1280px)";

function subscribeWide(onChange: () => void) {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Larga (≥1280 px) cabe todos os grupos; abaixo disso entra o "Mais ▾". No servidor assume larga (o ajuste vem já na hidratação). */
function useWide(): boolean {
  return useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE_QUERY).matches, () => true);
}

const GROUP_BASE = "flex min-h-10 shrink-0 items-center gap-2 rounded-field px-2.5 py-2 font-label text-label-md transition-colors duration-(--dur-state)";

/**
 * Menu C (JON-266 F2): grupos na barra de cima e, numa segunda linha, os submódulos do grupo atual como abas.
 * Abaixo de ~1280 px os grupos que não cabem vão para "Mais ▾" (o grupo da página atual nunca some). A busca
 * fica na própria barra. Só desenha o modelo de `features/painel/menu-format-models.ts`; destinos e permissões
 * são os mesmos dos outros formatos. Este arquivo só é baixado quando a pessoa escolhe o formato C.
 */
export function MenuTop({
  brand,
  grantedPermissions,
  userInitial,
  userName,
  notifications,
  unreadNotificationCount,
}: {
  brand: StoreBrand;
  grantedPermissions: string[];
  userInitial: string;
  userName: string;
  notifications: NotificationRow[];
  unreadNotificationCount: number;
}) {
  const pathname = usePathname();
  const wide = useWide();
  const active = findActiveItem(pathname);
  const model = topBarModel(new Set(grantedPermissions), active?.group?.key ?? null, !wide);
  const currentKey = active?.group?.key ?? "home";

  const groupLink = (entry: RailEntry) => {
    const current = entry.key === currentKey;
    return (
      <Link
        aria-current={current ? "page" : undefined}
        className={`${GROUP_BASE} ${current ? "bg-nav-active-bg font-semibold text-nav-active-fg" : "font-medium text-fg-muted hover:bg-raised hover:text-fg"}`}
        data-testid={`top-${entry.key}`}
        href={entry.href}
      >
        <Icon name={entry.icon} size={18} />
        {entry.label}
      </Link>
    );
  };

  return (
    <header className="fixed left-0 top-0 z-40 hidden w-full surface-glass border-b border-line md:block" data-testid="panel-menu-c">
      <nav aria-label="Menu do painel" className="flex h-16 items-center gap-3 px-margin-desktop">
        <Link aria-label={storeHomeLabel(brand.name)} className="mr-2 flex max-w-[13rem] shrink-0 items-center gap-2" data-testid="store-brand" href="/painel">
          <StoreMark brand={brand} size={32} />
          <span className="truncate font-headline text-body-sm font-semibold text-fg" data-testid="store-brand-name" title={brand.name}>
            {brand.name}
          </span>
        </Link>
        <ul className="flex min-w-0 flex-1 items-center gap-1">
          {model.bar.map((entry) => (
            <li key={entry.key}>{groupLink(entry)}</li>
          ))}
          {model.overflow.length > 0 ? (
            <li>
              <MoreGroups entries={model.overflow} />
            </li>
          ) : null}
        </ul>
        <button
          className="flex min-h-10 shrink-0 items-center gap-3 rounded-field border border-line bg-field px-3 py-2 font-label text-label-md text-fg-muted transition-colors duration-(--dur-state) hover:border-fg-muted hover:text-fg"
          data-testid="panel-search-trigger"
          onClick={openPanelSearch}
          type="button"
        >
          <Icon name="search" size={16} />
          <span className="sr-only 2xl:not-sr-only">Buscar tudo</span>
          <kbd className="rounded-field border border-line px-1.5 font-label text-label-sm">Ctrl K</kbd>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          <ThemeSwitcher />
          <NotificationBell initialNotifications={notifications} initialUnreadCount={unreadNotificationCount} />
          <div className="flex h-8 w-8 items-center justify-center rounded-full border border-line bg-raised font-label text-label-md text-fg" title={userName}>
            {userInitial}
          </div>
        </div>
      </nav>
      {model.tabs.length > 0 ? (
        <nav aria-label={`Itens de ${active?.group?.label ?? ""}`} className="relative flex h-11 items-end gap-1 overflow-x-auto border-t border-line px-margin-desktop" data-testid="top-tabs">
          {model.tabs.map((item) => {
            const current = active?.item.href === item.href;
            return (
              <Link
                aria-current={current ? "page" : undefined}
                className={`shrink-0 border-b-2 px-3 py-2 font-label text-label-md transition-colors duration-(--dur-state) ${current ? "border-nav-active-fg font-semibold text-nav-active-fg" : "border-transparent font-medium text-fg-muted hover:text-fg"}`}
                href={item.href}
                key={item.href}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      ) : null}
    </header>
  );
}

/** "Mais ▾": botão que abre a lista dos grupos que não couberam; Esc e clique fora fecham, e o foco volta ao botão. */
function MoreGroups({ entries }: { entries: RailEntry[] }) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={wrapper}>
      <button
        aria-expanded={open}
        aria-haspopup="true"
        className={`${GROUP_BASE} font-medium text-fg-muted hover:bg-raised hover:text-fg`}
        data-testid="top-more"
        onClick={() => setOpen((value) => !value)}
        ref={button}
        type="button"
      >
        Mais
        <Icon className={`transition-transform duration-(--dur-state) ${open ? "rotate-180" : ""}`} name="expand_more" size={16} />
      </button>
      {open ? (
        <ul className="absolute left-0 top-full z-50 mt-2 min-w-48 surface-glass-raised os-dialog-in rounded-panel border border-line p-1 shadow-xl" data-testid="top-more-list">
          {entries.map((entry) => (
            <li key={entry.key}>
              <Link className={`${GROUP_BASE} w-full font-medium text-fg hover:bg-raised`} href={entry.href} onClick={() => setOpen(false)}>
                <Icon name={entry.icon} size={18} />
                {entry.label}
              </Link>
            </li>
          ))}
          <li className="mt-1 border-t border-line pt-1">
            <LogoutButton variant="nav" />
          </li>
        </ul>
      ) : null}
    </div>
  );
}
