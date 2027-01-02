"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { MASTER_NAV_ITEMS } from "@/features/master/nav-items";
import { Icon } from "@/components/ui/icon";

/** Itens do menu MASTER, usados pela barra lateral (desktop) e pela gaveta (celular). */
export function MasterNavList({ onNavigate, isMaster = false }: { onNavigate?: () => void; isMaster?: boolean }) {
  const pathname = usePathname();
  return (
    <ul className="space-y-1">
      {MASTER_NAV_ITEMS.filter((item) => !item.masterOnly || isMaster).map((item) => {
        const active = item.href === "/master" ? pathname === "/master" : pathname.startsWith(item.href);
        return (
          <li key={item.href}>
            <Link
              aria-current={active ? "page" : undefined}
              className={
                active
                  ? "flex items-center gap-3 rounded-lg border-l-2 border-tertiary bg-surface-container-low px-3 py-2 font-bold text-tertiary transition-colors duration-(--dur-enter) hover:bg-surface-container-high"
                  : "flex items-center gap-3 rounded-lg border-l-2 border-transparent px-3 py-2 font-medium text-on-surface-variant transition-colors duration-(--dur-enter) hover:bg-surface-container-high hover:text-on-surface"
              }
              href={item.href}
              onClick={onNavigate}
            >
              <Icon name={item.icon} size={24} />
              <span className="font-label text-label-md">{item.label}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
