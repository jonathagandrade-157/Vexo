/**
 * JON-266 D (pendência b) — o núcleo de ícones da vitrine.
 *
 * A vitrine e os componentes compartilhados importam `IconCore` (núcleo, ~40 ícones um a um) em vez de `Icon` (mapa completo,
 * ~140 ícones): é o que mantém o JS da loja pequeno. Dois riscos que este teste fecha:
 *  1. alguém voltar a importar o mapa completo na vitrine (o peso volta);
 *  2. alguém usar na vitrine um nome que não está no núcleo (o ícone viraria o fallback do mapa completo, baixando o chunk grande).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CORE_ICONS, hasCoreIcon } from "@/components/ui/icon-core";
import { STORE_ICONS, hasStoreIcon } from "@/components/ui/icon-store";
import { hasIcon } from "@/components/ui/icon";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith(".tsx") ? [path] : [];
  });
}

const STOREFRONT = [...walk("components/storefront"), ...walk("app/loja")];
const SHARED = ["components/ui/button.tsx", "components/ui/select-field.tsx", "components/ui/text-field.tsx"];

describe("núcleo de ícones (JON-266 D)", () => {
  it("vitrine e primitivos compartilhados não importam o mapa completo", () => {
    for (const file of [...STOREFRONT, ...SHARED]) {
      const source = readFileSync(file, "utf8");
      expect(/from "@\/components\/ui\/icon"/.test(source), `${file} importa o mapa completo de ícones`).toBe(false);
    }
  });

  it("todo nome de ícone usado na vitrine está nos dois níveis do núcleo", () => {
    const missing: string[] = [];
    for (const file of STOREFRONT) {
      const source = readFileSync(file, "utf8");
      const names = new Set<string>();
      for (const m of source.matchAll(/\b(?:name|icon)(?:=|: )"([a-z_0-9]+)"/g)) names.add(m[1]!);
      // Mapas de nome → ícone (ex.: PAYMENT_METHOD_ICON = { pix: "bolt" }).
      for (const m of source.matchAll(/\b[A-Z_]*ICONS?\b[^=\n]*=\s*\{([^}]*)\}/g)) {
        for (const v of m[1]!.matchAll(/:\s*"([a-z_0-9]+)"/g)) names.add(v[1]!);
      }
      for (const name of names) {
        // Só nomes que existem como ícone: `name="email"` de campo de formulário não é ícone.
        if (hasIcon(name) && !hasCoreIcon(name) && !hasStoreIcon(name)) missing.push(`${file}: ${name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("o núcleo é pequeno de propósito", () => {
    // Se passar disso, vale rever o que entrou: o ganho de peso da loja depende de o núcleo continuar enxuto.
    expect(Object.keys(CORE_ICONS).length).toBeLessThanOrEqual(16);
    expect(Object.keys(CORE_ICONS).length + Object.keys(STORE_ICONS).length).toBeLessThanOrEqual(60);
    // Um nome não mora nos dois níveis.
    expect(Object.keys(CORE_ICONS).filter((name) => name in STORE_ICONS)).toEqual([]);
  });
});
