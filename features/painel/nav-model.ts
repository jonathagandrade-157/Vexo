import {
  ALL_NAV_ITEMS,
  HOME_ITEM,
  NAV_GROUPS,
  type NavGroup,
  type NavGroupKey,
  type NavItem,
} from "@/components/painel/nav-items";

/**
 * JON-266 F — funções PURAS sobre a árvore de `nav-items`. Todo formato de
 * menu (barra lateral, celular, Ctrl+K, trilha, abas) passa por aqui, então
 * o que cada usuário enxerga é decidido num lugar só.
 */

export interface VisibleGroup extends Omit<NavGroup, "items"> {
  items: NavItem[];
}

/** Chaves de permissão que algum item da árvore exige (sem repetição). */
export function requiredNavPermissions(): string[] {
  return [...new Set(ALL_NAV_ITEMS.map((item) => item.requiresPermission).filter((p): p is string => Boolean(p)))];
}

export function isItemVisible(item: NavItem, granted: ReadonlySet<string>): boolean {
  return !item.requiresPermission || granted.has(item.requiresPermission);
}

/** Um grupo aparece se o usuário puder ver pelo menos um submódulo. */
export function visibleGroups(granted: ReadonlySet<string>): VisibleGroup[] {
  return NAV_GROUPS.map((group) => ({ ...group, items: group.items.filter((item) => isItemVisible(item, granted)) })).filter(
    (group) => group.items.length > 0,
  );
}

/** Destinos que o usuário enxerga, em ordem de menu (início + submódulos). */
export function visibleDestinations(granted: ReadonlySet<string>): NavItem[] {
  return [HOME_ITEM, ...visibleGroups(granted).flatMap((g) => g.items)];
}

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * O item "atual" é o de prefixo MAIS LONGO que casa com a rota (ex.:
 * `/painel/financeiro/margem` ganha de `/painel/financeiro`). Início só casa
 * exato. Considera TODOS os itens (não só os visíveis) para que uma página
 * aberta por link direto ainda saiba em que módulo está.
 */
export function findActiveItem(pathname: string): { group: NavGroup | null; item: NavItem } | null {
  if (pathname === HOME_ITEM.href) return { group: null, item: HOME_ITEM };
  let best: { group: NavGroup; item: NavItem; length: number } | null = null;
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      for (const prefix of [item.href, ...(item.match ?? [])]) {
        if (matchesPrefix(pathname, prefix) && (!best || prefix.length > best.length)) {
          best = { group, item, length: prefix.length };
        }
      }
    }
  }
  return best ? { group: best.group, item: best.item } : null;
}

/** Destino de toque em um grupo: o primeiro submódulo visível. */
export function groupEntryHref(group: VisibleGroup): string {
  return group.items[0]?.href ?? HOME_ITEM.href;
}

export interface Crumb {
  label: string;
  href: string | null;
}

/** Trilha "Grupo / Módulo" para a rota atual (vazia no Início e em rotas fora da árvore). */
export function buildBreadcrumb(pathname: string): Crumb[] {
  const active = findActiveItem(pathname);
  if (!active || !active.group) return [];
  return [
    { label: active.group.label, href: null },
    { label: active.item.label, href: active.item.href },
  ];
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** Busca de destinos (Ctrl+K): rótulo, grupo e palavras-chave, sem acento. */
export function searchDestinations(query: string, granted: ReadonlySet<string>, limit = 8): { item: NavItem; groupLabel: string | null }[] {
  const q = normalize(query.trim());
  const all = [
    { item: HOME_ITEM, groupLabel: null as string | null },
    ...visibleGroups(granted).flatMap((g) => g.items.map((item) => ({ item, groupLabel: g.label as string | null }))),
  ];
  if (!q) return all.slice(0, limit);
  return all
    .map((entry) => {
      const label = normalize(entry.item.label);
      const haystack = [label, normalize(entry.groupLabel ?? ""), ...(entry.item.keywords ?? []).map(normalize)];
      const score = label.startsWith(q) ? 0 : label.includes(q) ? 1 : haystack.some((h) => h.includes(q)) ? 2 : 3;
      return { entry, score };
    })
    .filter((r) => r.score < 3)
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((r) => r.entry);
}

export function groupOfKey(key: NavGroupKey): NavGroup {
  return NAV_GROUPS.find((g) => g.key === key)!;
}
