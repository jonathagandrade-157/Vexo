"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { MASTER_NAV_ITEMS } from "@/features/master/nav-items";

/** Itens do menu MASTER, usados pela barra lateral (desktop) e pela gaveta (celular). */
export function MasterNavList({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <ul className="space-y-1">
      {MASTER_NAV_ITEMS.map((item) => {
        const active = item.href === "/master" ? pathname === "/master" : pathname.startsWith(item.href);
        return (
          <li key={item.href}>
            <Link
              aria-current={active ? "page" : undefined}
              className={
                active
                  ? "flex items-center gap-3 rounded-lg border-l-2 border-tertiary bg-surface-container-low px-3 py-2 font-bold text-tertiary transition-colors duration-200 hover:bg-surface-container-high"
                  : "flex items-center gap-3 rounded-lg border-l-2 border-transparent px-3 py-2 font-medium text-on-surface-variant transition-colors duration-200 hover:bg-surface-container-high hover:text-on-surface"
              }
              href={item.href}
              onClick={onNavigate}
            >
              <span aria-hidden="true" className="material-symbols-outlined">
                {item.icon}
              </span>
              <span className="font-label text-label-md">{item.label}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
