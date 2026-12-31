import Link from "next/link";

export interface TabsNavItem {
  key: string;
  label: string;
  href: string;
  /** Número ao lado do rótulo (ex.: pedidos da aba). */
  count?: number;
}

/**
 * Abas de módulo (JON-266 F): sublinhado na atual, contagem opcional, rolagem
 * horizontal no celular. Só desenha; quem escolhe as abas e a permissão de
 * cada uma é `ModuleTabs` (abas do módulo) ou a própria página (abas por filtro).
 */
export function TabsNav({ tabs, active, label }: { tabs: TabsNavItem[]; active: string; label: string }) {
  return (
    <nav aria-label={label} className="flex gap-1 overflow-x-auto border-b border-line" data-testid="module-tabs">
      {tabs.map((tab) => {
        const current = tab.key === active;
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
            {tab.count === undefined ? null : <span className="rounded-full bg-raised px-2 font-label text-label-sm tabular-nums text-fg-muted">{tab.count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
