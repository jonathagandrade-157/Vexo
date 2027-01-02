import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ALL_NAV_ITEMS, HOME_ITEM, MODULE_TABS, NAV_GROUPS } from "@/components/painel/nav-items";
import { hasIcon } from "@/components/ui/icon";
import {
  buildBreadcrumb,
  findActiveItem,
  groupEntryHref,
  requiredNavPermissions,
  searchDestinations,
  visibleDestinations,
  visibleGroups,
} from "@/features/painel/nav-model";

const ROOT = process.cwd();

/** Rotas reais: todo `app/**\/page.tsx`, com segmentos dinâmicos `[x]` casando qualquer valor. */
function collectPageRoutes(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectPageRoutes(full, `${prefix}/${entry}`));
    else if (entry === "page.tsx") out.push(prefix || "/");
  }
  return out;
}
const PAGE_ROUTES = collectPageRoutes(join(ROOT, "app"));

function routeExists(href: string): boolean {
  const segments = href.split("/").filter(Boolean);
  return PAGE_ROUTES.some((route) => {
    const parts = route.split("/").filter(Boolean);
    return parts.length === segments.length && parts.every((p, i) => p.startsWith("[") || p === segments[i]);
  });
}

const MIGRATIONS = readdirSync(join(ROOT, "supabase/migrations"))
  .filter((f) => f.endsWith(".sql"))
  .map((f) => readFileSync(join(ROOT, "supabase/migrations", f), "utf8"))
  .join("\n");

describe("árvore de navegação do painel (JON-266 F)", () => {
  it("todo item aponta para uma rota que existe", () => {
    const missing = [HOME_ITEM, ...ALL_NAV_ITEMS].filter((i) => !routeExists(i.href)).map((i) => i.href);
    expect(missing).toEqual([]);
  });

  it("todo prefixo de `match` e toda aba também apontam para rotas existentes", () => {
    const prefixes = ALL_NAV_ITEMS.flatMap((i) => i.match ?? []);
    expect(prefixes.filter((p) => !routeExists(p))).toEqual([]);
    const tabHrefs = Object.values(MODULE_TABS).flatMap((tabs) => tabs.map((t) => t.href));
    expect(tabHrefs.filter((h) => !routeExists(h))).toEqual([]);
  });

  it("toda aba é também um destino da árvore (mesma permissão e feature)", () => {
    const hrefs = new Set(ALL_NAV_ITEMS.map((i) => i.href));
    const orphan = Object.entries(MODULE_TABS).flatMap(([key, tabs]) => tabs.filter((t) => !hrefs.has(t.href)).map((t) => `${key}:${t.href}`));
    // Abas "Produtos/Categorias" e "Posição/Séries" apontam para rotas filhas ou irmãs; só
    // `estoque/series` não é item próprio (é aba do Estoque) e é a única exceção aceita.
    expect(orphan).toEqual(["estoque:/painel/estoque/series"]);
  });

  it("não há destino repetido e todo ícone existe no mapa de ícones", () => {
    const hrefs = ALL_NAV_ITEMS.map((i) => i.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(ALL_NAV_ITEMS.filter((i) => !hasIcon(i.icon)).map((i) => i.icon)).toEqual([]);
    expect(NAV_GROUPS.filter((g) => !hasIcon(g.icon)).map((g) => g.icon)).toEqual([]);
  });

  it("toda chave de permissão e de feature usada existe nas migrations", () => {
    const missingPermissions = requiredNavPermissions().filter((key) => !MIGRATIONS.includes(`'${key}'`));
    expect(missingPermissions).toEqual([]);
    const featureKeys = [...new Set(ALL_NAV_ITEMS.map((i) => i.featureKey).filter((k): k is string => Boolean(k)))];
    expect(featureKeys.filter((key) => !MIGRATIONS.includes(`'${key}'`))).toEqual([]);
  });

  it("as páginas exigem a mesma permissão que o menu declara", () => {
    // ERP: a página lê pelas tabelas, e é a RLS que exige `erp.view`; a página só consulta `erp.manage` (botões).
    const enforcedByRls = new Set(["/painel/configuracoes/erp"]);
    for (const item of ALL_NAV_ITEMS.filter((i) => i.requiresPermission && !enforcedByRls.has(i.href))) {
      const file = join(ROOT, "app", item.href.replace(/^\//, ""), "page.tsx");
      expect(existsSync(file), item.href).toBe(true);
      expect(readFileSync(file, "utf8"), `${item.href} deveria checar ${item.requiresPermission}`).toContain(`"${item.requiresPermission}"`);
    }
  });

  it("sem permissão em nenhum submódulo, o grupo some; com uma, o grupo aparece só com o que ela libera", () => {
    const none = new Set<string>();
    expect(visibleGroups(none).map((g) => g.key)).toEqual(["vendas", "catalogo", "canais", "configuracoes"]);
    expect(visibleDestinations(none).map((i) => i.href)).not.toContain("/painel/financeiro");
    const financeOnly = new Set(["finance.view"]);
    const finance = visibleGroups(financeOnly).find((g) => g.key === "financeiro")!;
    expect(finance.items.map((i) => i.href)).toEqual(["/painel/financeiro", "/painel/financeiro/conciliacao"]);
    expect(groupEntryHref(finance)).toBe("/painel/financeiro");
  });

  it("o item atual é o de prefixo mais longo e o detalhe fica no módulo certo", () => {
    expect(findActiveItem("/painel")?.item.href).toBe("/painel");
    expect(findActiveItem("/painel/financeiro")?.item.href).toBe("/painel/financeiro");
    expect(findActiveItem("/painel/financeiro/margem")?.item.href).toBe("/painel/financeiro/margem");
    expect(findActiveItem("/painel/canais/anuncios")?.item.href).toBe("/painel/canais/anuncios");
    expect(findActiveItem("/painel/canais/pedidos/abc")?.item.href).toBe("/painel/pedidos");
    expect(findActiveItem("/painel/configuracoes/erp/conector")?.item.href).toBe("/painel/configuracoes/erp");
    expect(findActiveItem("/painel/produtos/123/editar")?.group?.key).toBe("catalogo");
    expect(findActiveItem("/painel/pdv/vendas/9")?.item.href).toBe("/painel/pdv");
    expect(findActiveItem("/painel/nao-existe")).toBeNull();
  });

  it("a trilha mostra Grupo / Módulo e fica vazia no Início", () => {
    expect(buildBreadcrumb("/painel")).toEqual([]);
    expect(buildBreadcrumb("/painel/pedidos")).toEqual([
      { label: "Vendas", href: null },
      { label: "Pedidos", href: "/painel/pedidos" },
    ]);
  });

  it("a busca de destinos ignora acento, respeita permissão e usa palavras-chave", () => {
    const granted = new Set<string>();
    expect(searchDestinations("pedido", granted)[0]?.item.href).toBe("/painel/pedidos");
    expect(searchDestinations("nota fiscal", new Set(["fiscal.view"]))[0]?.item.href).toBe("/painel/fiscal");
    expect(searchDestinations("nota fiscal", granted)).toEqual([]);
    expect(searchDestinations("configuracoes", granted).some((r) => r.groupLabel === "Configurações")).toBe(true);
  });
});
