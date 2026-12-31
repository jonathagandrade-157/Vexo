"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { Logo } from "@/components/brand/logo";
import { Icon } from "@/components/ui/icon";
import { findActiveItem, isItemVisible, visibleGroups } from "@/features/painel/nav-model";
import { HOME_ITEM, type NavItem } from "./nav-items";
import { LogoutButton } from "./logout-button";
import { useOpenGroups } from "./nav-open-groups";
import { openPanelSearch } from "./panel-search-events";

const ROW = "flex min-h-10 items-center gap-3 rounded-field py-2 pr-3 transition-colors duration-(--dur-state)";
/** Início e grupos começam pelo ícone; os submódulos não têm ícone e entram recuados, depois do início do texto do grupo. */
const PAD_TOP = "pl-3";
const PAD_NESTED = "pl-12";
const ROW_IDLE = `${ROW} font-medium text-fg-muted hover:bg-raised hover:text-fg`;
const ROW_ACTIVE = `${ROW} bg-nav-active-bg font-semibold text-nav-active-fg`;

/**
 * Menu A (padrão do painel, JON-266 F): barra fixa de 256 px com a marca e a
 * busca no topo, Início e seis grupos que abrem e fecham. Este componente só
 * DESENHA: os destinos, as permissões e a regra de "qual é a página atual"
 * vêm da árvore de `nav-items` (`features/painel/nav-model.ts`), a mesma que
 * a barra do celular, a busca e as abas leem.
 *
 * `grantedPermissions` e `unlockedFeatures` vêm do layout (servidor); o
 * Client Component só desenha o cadeado, a fonte de verdade é o servidor.
 */
export function Sidebar({
  tenantName,
  unlockedFeatures,
  grantedPermissions,
}: {
  tenantName: string;
  unlockedFeatures: string[];
  grantedPermissions: string[];
}) {
  const pathname = usePathname();
  const granted = new Set(grantedPermissions);
  const unlocked = new Set(unlockedFeatures);
  const active = findActiveItem(pathname);
  const groups = visibleGroups(granted);
  const { isOpen, toggle } = useOpenGroups(active?.group?.key ?? null);

  const renderItem = (item: NavItem, nested: boolean) => {
    const current = active?.item.href === item.href;
    const locked = Boolean(item.featureKey) && !unlocked.has(item.featureKey!);
    return (
      <Link
        aria-current={current ? "page" : undefined}
        className={`${current ? ROW_ACTIVE : ROW_IDLE} ${nested ? PAD_NESTED : PAD_TOP}`}
        href={item.href}
      >
        {nested ? null : <Icon name={item.icon} size={18} />}
        <span className="flex-1 font-label text-label-md">{item.label}</span>
        {locked ? (
          <span title="Disponível em planos superiores">
            <Icon className="text-fg-muted" label="Disponível em planos superiores" name="lock" size={14} />
          </span>
        ) : null}
      </Link>
    );
  };

  return (
    <nav aria-label="Menu do painel" className="fixed left-0 top-0 hidden h-screen w-64 flex-col border-r border-line bg-sidebar py-unit md:flex" data-testid="panel-sidebar">
      <div className="mb-4 mt-4 px-gutter">
        <Link aria-label="Only Seller, página inicial" className="inline-flex" href="/painel">
          <Logo height={22} />
        </Link>
        <p className="mt-1 truncate font-label text-label-sm text-fg-muted" title={tenantName}>
          {tenantName}
        </p>
      </div>

      <div className="mb-2 px-unit">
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

      <div className="min-h-0 flex-1 overflow-y-auto px-unit">
        <ul className="space-y-1">
          <li>{renderItem(HOME_ITEM, false)}</li>
          {groups.map((group) => {
            const open = isOpen(group.key);
            const panelId = `nav-grupo-${group.key}`;
            const hasCurrent = active?.group?.key === group.key;
            return (
              <li key={group.key}>
                <button
                  aria-controls={panelId}
                  aria-expanded={open}
                  className={`${ROW} ${PAD_TOP} w-full text-left font-medium ${hasCurrent ? "text-fg" : "text-fg-muted"} hover:bg-raised hover:text-fg`}
                  data-testid={`nav-group-${group.key}`}
                  onClick={() => toggle(group.key)}
                  type="button"
                >
                  <Icon name={group.icon} size={18} />
                  <span className="flex-1 font-label text-label-md">{group.label}</span>
                  <Icon className={`text-fg-muted transition-transform duration-(--dur-state) ${open ? "rotate-180" : ""}`} name="expand_more" size={16} />
                </button>
                <div className={`grid transition-[grid-template-rows] duration-(--dur-state) ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} id={panelId}>
                  <ul className="min-h-0 space-y-1 overflow-hidden" inert={!open}>
                    {group.items.filter((item) => isItemVisible(item, granted)).map((item) => (
                      <li key={item.href}>{renderItem(item, true)}</li>
                    ))}
                  </ul>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="mt-auto border-t border-line px-unit pt-2">
        <LogoutButton variant="nav" />
      </div>
    </nav>
  );
}
