import { HOME_ITEM, type NavGroupKey, type NavItem } from "@/components/painel/nav-items";
import type { PanelTasks } from "./panel-tasks-logic";
import { groupEntryHref, visibleGroups, type VisibleGroup } from "./nav-model";

/**
 * JON-266 F2 — o que cada formato de menu mostra, como dados PUROS. Os componentes B e C só desenham estes
 * modelos, e `tests/unit/menu-format-models.test.ts` prova que, para qualquer conjunto de permissões, os três
 * formatos oferecem exatamente os mesmos destinos (o formato muda o desenho, nunca o que a pessoa pode abrir).
 */

export interface RailEntry {
  key: NavGroupKey | "home";
  label: string;
  /** Texto curto para o trilho de 84 px, onde "Configurações" não cabe; o nome completo continua sendo o `label`. */
  railLabel: string;
  icon: string;
  /** Toque no ícone: Início ou o primeiro submódulo que a pessoa pode ver. */
  href: string;
}

export interface PanelSection {
  /** `null` = sem título (grupo ativo, o título é o do painel). */
  label: string | null;
  items: NavItem[];
}

export interface RailModel {
  rail: RailEntry[];
  panelTitle: string;
  sections: PanelSection[];
}

const RAIL_SHORT_LABEL: Partial<Record<NavGroupKey, string>> = { configuracoes: "Config." };

function entryOf(group: VisibleGroup): RailEntry {
  return { key: group.key, label: group.label, railLabel: RAIL_SHORT_LABEL[group.key] ?? group.label, icon: group.icon, href: groupEntryHref(group) };
}

const HOME_ENTRY: RailEntry = { key: "home", label: HOME_ITEM.label, railLabel: HOME_ITEM.label, icon: HOME_ITEM.icon, href: HOME_ITEM.href };

/** B: trilho com Início + grupos; o submenu mostra o grupo ativo, ou todos (por grupo) quando se está no Início. */
export function railModel(granted: ReadonlySet<string>, activeGroup: NavGroupKey | null): RailModel {
  const groups = visibleGroups(granted);
  const rail: RailEntry[] = [HOME_ENTRY, ...groups.map(entryOf)];
  const current = activeGroup ? groups.find((g) => g.key === activeGroup) : undefined;
  if (current) return { rail, panelTitle: current.label, sections: [{ label: null, items: current.items }] };
  return { rail, panelTitle: HOME_ITEM.label, sections: groups.map((g) => ({ label: g.label, items: g.items })) };
}

export interface TopBarModel {
  /** Grupos que cabem na barra. */
  bar: RailEntry[];
  /** Grupos que, em tela estreita, vão para "Mais ▾". */
  overflow: RailEntry[];
  /** Abas: os submódulos do grupo ativo (vazio no Início). */
  tabs: NavItem[];
}

/** Quantos grupos cabem na barra abaixo de ~1280 px (Início + 3 grupos); acima disso cabem todos. */
export const TOP_BAR_NARROW_GROUPS = 3;

export function topBarModel(granted: ReadonlySet<string>, activeGroup: NavGroupKey | null, narrow: boolean): TopBarModel {
  const groups = visibleGroups(granted);
  const entries = groups.map(entryOf);
  // O grupo ativo nunca fica escondido em "Mais": quem está nele precisa ver onde está.
  const keepIndex = narrow ? new Set(entries.slice(0, TOP_BAR_NARROW_GROUPS).map((e) => e.key)) : new Set(entries.map((e) => e.key));
  if (narrow && activeGroup) keepIndex.add(activeGroup);
  const bar: RailEntry[] = [HOME_ENTRY, ...entries.filter((e) => keepIndex.has(e.key))];
  const overflow = entries.filter((e) => !keepIndex.has(e.key));
  const tabs = activeGroup ? (groups.find((g) => g.key === activeGroup)?.items ?? []) : [];
  return { bar, overflow, tabs };
}

/**
 * Contadores do submenu B, vindos das mesmas contas do "Precisa de você" do Início. Só entra o que a pessoa
 * pode ver e o que não falhou ao carregar (`null` nunca vira zero); zero não mostra nada.
 */
export function menuCounters(tasks: PanelTasks | null): Record<string, number> {
  if (!tasks) return {};
  const byKey = new Map(tasks.tasks.map((t) => [t.key, t.count]));
  const sum = (keys: Array<"confirm_payment" | "prepare" | "paid_after_cancel" | "ship" | "pickup" | "out_of_stock">) => {
    const parts = keys.map((k) => byKey.get(k)).filter((v): v is number | null => v !== undefined);
    if (parts.length === 0 || parts.some((v) => v === null)) return null;
    return (parts as number[]).reduce((a, b) => a + b, 0);
  };
  const out: Record<string, number> = {};
  const put = (href: string, value: number | null) => {
    if (value && value > 0) out[href] = value;
  };
  put("/painel/pedidos", sum(["confirm_payment", "prepare", "paid_after_cancel"]));
  put("/painel/expedicao", sum(["ship", "pickup"]));
  put("/painel/produtos", sum(["out_of_stock"]));
  return out;
}
