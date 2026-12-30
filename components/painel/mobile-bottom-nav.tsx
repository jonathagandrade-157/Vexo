"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { Icon } from "@/components/ui/icon";
import { MOBILE_NAV_ITEMS } from "./nav-items";

/** `vexo_dashboard_principal_mobile` — só 4 itens no bottom nav, não a lista inteira do sidebar de desktop. */
export function MobileBottomNav() {
  const pathname = usePathname();

  return (
    <nav className="fixed bottom-0 z-50 flex h-[64px] w-full items-center justify-around surface-glass border-t border-line px-2 md:hidden">
      {MOBILE_NAV_ITEMS.map((item) => {
        const active = item.href === "/painel" ? pathname === "/painel" : pathname.startsWith(item.href);
        return (
          <Link
            className={
              active
                ? "flex h-full w-16 flex-col items-center justify-center gap-1 text-accent-fg"
                : "flex h-full w-16 flex-col items-center justify-center gap-1 text-fg-muted transition-colors hover:text-fg"
            }
            aria-current={active ? "page" : undefined}
            href={item.href}
            key={item.href}
          >
            <Icon name={item.icon} size={20} />
            <span className={active ? "font-label text-[11px] font-semibold" : "font-label text-[11px] font-medium"}>
              {item.href === "/painel/configuracoes" ? "Config." : item.label}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
