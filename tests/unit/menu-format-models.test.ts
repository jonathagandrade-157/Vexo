import { describe, expect, it } from "vitest";

import { HOME_ITEM, NAV_GROUPS, type NavGroupKey } from "@/components/painel/nav-items";
import {
  DEFAULT_MENU_FORMAT,
  MENU_FORMATS,
  isMenuFormat,
  menuFormatStorageKey,
  parseMenuFormat,
} from "@/features/painel/menu-format";
import { menuCounters, railModel, topBarModel } from "@/features/painel/menu-format-models";
import { requiredNavPermissions, visibleDestinations, visibleGroups } from "@/features/painel/nav-model";
import type { PanelTasks } from "@/features/painel/panel-tasks-logic";

/** Conjuntos de permissões que importam: tudo, nada, cada permissão sozinha e "tudo menos uma". */
const ALL = requiredNavPermissions();
const PERMISSION_SETS: Array<{ name: string; granted: Set<string> }> = [
  { name: "dono (tudo)", granted: new Set(ALL) },
  { name: "sem nenhuma permissão", granted: new Set() },
  ...ALL.map((p) => ({ name: `só ${p}`, granted: new Set([p]) })),
  ...ALL.map((p) => ({ name: `tudo menos ${p}`, granted: new Set(ALL.filter((x) => x !== p)) })),
];
const GROUP_STATES: Array<NavGroupKey | null> = [null, ...NAV_GROUPS.map((g) => g.key)];

describe("formato do menu: preferência", () => {
  it("A é o padrão e valor desconhecido, vazio ou adulterado cai nele", () => {
    expect(DEFAULT_MENU_FORMAT).toBe("a");
    expect(MENU_FORMATS).toEqual(["a", "b", "c"]);
    for (const bad of [undefined, null, "", "d", "A", "b ", "<script>", "../a", "constructor"]) expect(parseMenuFormat(bad as string | null | undefined)).toBe("a");
    for (const ok of MENU_FORMATS) expect(parseMenuFormat(ok)).toBe(ok);
    expect(isMenuFormat("c")).toBe(true);
    expect(isMenuFormat("z")).toBe(false);
  });

  it("a chave leva o id da pessoa (duas pessoas no mesmo navegador não se misturam) e só tem caracteres seguros", () => {
    const a = menuFormatStorageKey("11111111-aaaa-bbbb-cccc-000000000001");
    const b = menuFormatStorageKey("22222222-aaaa-bbbb-cccc-000000000002");
    expect(a).not.toBe(b);
    expect(menuFormatStorageKey("x; Path=/; evil=1")).toMatch(/^os_menu_[a-zA-Z0-9-]+$/);
  });
});

describe("os três formatos oferecem os mesmos destinos e permissões (JON-266 F2)", () => {
  for (const { name, granted } of PERMISSION_SETS) {
    it(`${name}: A, B e C alcançam exatamente os destinos visíveis`, () => {
      const expected = new Set(visibleDestinations(granted).map((i) => i.href));

      // A: grupos com todos os itens, mais o Início.
      const sidebar = new Set([HOME_ITEM.href, ...visibleGroups(granted).flatMap((g) => g.items.map((i) => i.href))]);
      expect(sidebar).toEqual(expected);

      // B: em cada estado (Início ou cada grupo ativo) o trilho + submenu só mostram destinos visíveis; juntando os
      // estados, nada falta. Ir a um grupo pelo trilho é um toque (o href do trilho já é o do primeiro item).
      const reachedB = new Set<string>();
      for (const state of GROUP_STATES) {
        const model = railModel(granted, state);
        const hrefs = [...model.rail.map((r) => r.href), ...model.sections.flatMap((s) => s.items.map((i) => i.href))];
        for (const href of hrefs) expect(expected.has(href), `${state}: ${href}`).toBe(true);
        for (const href of hrefs) reachedB.add(href);
      }
      expect(reachedB).toEqual(expected);
      // Em cada grupo ativo, o submenu tem TODOS os itens dele (não basta alcançá-los por outro estado).
      for (const group of visibleGroups(granted)) {
        expect(railModel(granted, group.key).sections.flatMap((s) => s.items.map((i) => i.href))).toEqual(group.items.map((i) => i.href));
      }

      // C: barra + "Mais" + abas; larga ou estreita, mesmos destinos.
      for (const narrow of [false, true]) {
        const reachedC = new Set<string>();
        for (const state of GROUP_STATES) {
          const model = topBarModel(granted, state, narrow);
          const hrefs = [...model.bar.map((r) => r.href), ...model.overflow.map((r) => r.href), ...model.tabs.map((i) => i.href)];
          for (const href of hrefs) expect(expected.has(href), `${state}/${narrow}: ${href}`).toBe(true);
          for (const href of hrefs) reachedC.add(href);
        }
        expect(reachedC).toEqual(expected);
        for (const group of visibleGroups(granted)) {
          expect(topBarModel(granted, group.key, narrow).tabs.map((i) => i.href)).toEqual(group.items.map((i) => i.href));
        }
      }
    });
  }

  it("quem não vê um grupo não o vê em formato nenhum (nem no trilho, nem na barra, nem em Mais)", () => {
    const granted = new Set<string>();
    const hidden = NAV_GROUPS.filter((g) => !visibleGroups(granted).some((v) => v.key === g.key)).map((g) => g.key as string);
    expect(hidden.length).toBeGreaterThan(0);
    for (const state of GROUP_STATES) {
      expect(railModel(granted, state).rail.map((r) => r.key as string).filter((k) => hidden.includes(k))).toEqual([]);
      for (const narrow of [false, true]) {
        const model = topBarModel(granted, state, narrow);
        expect([...model.bar, ...model.overflow].map((r) => r.key as string).filter((k) => hidden.includes(k))).toEqual([]);
      }
    }
  });

  it("C estreito: o grupo da página atual nunca vai para 'Mais' e a barra não passa de Início + 3 grupos (+ o ativo)", () => {
    const granted = new Set(ALL);
    for (const key of NAV_GROUPS.map((g) => g.key)) {
      const model = topBarModel(granted, key, true);
      expect(model.bar.some((e) => e.key === key)).toBe(true);
      expect(model.bar.length).toBeLessThanOrEqual(1 + 3 + 1);
      expect(model.overflow.some((e) => e.key === key)).toBe(false);
    }
    expect(topBarModel(granted, null, true).overflow.length).toBeGreaterThan(0);
    expect(topBarModel(granted, null, false).overflow).toEqual([]);
  });

  it("B: o submenu do grupo ativo traz só os itens dele; no Início traz todos os grupos", () => {
    const granted = new Set(ALL);
    const vendas = railModel(granted, "vendas");
    expect(vendas.panelTitle).toBe("Vendas");
    expect(vendas.sections).toHaveLength(1);
    expect(vendas.sections[0]!.items.map((i) => i.href)).toContain("/painel/pedidos");
    const home = railModel(granted, null);
    expect(home.sections.map((s) => s.label)).toEqual(visibleGroups(granted).map((g) => g.label));
  });
});

describe("contadores do submenu B", () => {
  const tasks = (list: PanelTasks["tasks"]): PanelTasks => ({ hasOrders: true, tasks: list });

  it("soma o que precisa de ação em Pedidos, Expedição e Produtos, e zero não aparece", () => {
    const counters = menuCounters(
      tasks([
        { key: "confirm_payment", count: 2 },
        { key: "prepare", count: 3 },
        { key: "paid_after_cancel", count: 0 },
        { key: "ship", count: 4 },
        { key: "pickup", count: 1 },
        { key: "out_of_stock", count: 0 },
      ]),
    );
    expect(counters).toEqual({ "/painel/pedidos": 5, "/painel/expedicao": 5 });
  });

  it("leitura que falhou (null) nunca vira número, e sem acesso a uma área ela não ganha contador", () => {
    expect(menuCounters(tasks([{ key: "prepare", count: null }, { key: "confirm_payment", count: 3 }, { key: "paid_after_cancel", count: 0 }]))).toEqual({});
    expect(menuCounters(tasks([{ key: "ship", count: 2 }]))).toEqual({ "/painel/expedicao": 2 });
    expect(menuCounters(null)).toEqual({});
    expect(menuCounters(tasks([]))).toEqual({});
  });
});
