import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { STOREFRONT_TEMPLATES } from "@/features/settings/appearance-schema";

/**
 * JON-266 parte E — o rascunho `supabase/migrations/20270102134000_storefront_appearance.sql` e o código precisam concordar.
 * Regra de ouro: o app nunca oferece um valor que o banco recusaria (o contrário é permitido de propósito: os 5 ids extras
 * da C-2 entram no CHECK já agora para não exigir uma segunda janela).
 */
const DRAFT = readFileSync("supabase/migrations/20270102134000_storefront_appearance.sql", "utf8");

function listAfter(sql: string, anchor: RegExp): string[] {
  const match = sql.match(new RegExp(anchor.source + String.raw`\s*\(([^)]*)\)`, "s"));
  if (!match) throw new Error(`lista não encontrada: ${anchor}`);
  return [...match[1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
}

/** Contrato das cinco opções de personalização (o código da tela, na janela, importa daqui ou repete estes valores). */
export const APPEARANCE_SETTINGS_CONTRACT = {
  font_pair: ["padrao", "classica", "moderna", "elegante"],
  card_format: ["1:1", "3:4", "4:5"],
  corners: ["reto", "suave", "redondo"],
  density: ["compacta", "confortavel", "espacosa"],
  header_style: ["classico", "centralizado", "minimo"],
} as const;

describe("rascunho da parte E (modelo casa e appearance_settings)", () => {
  it("o CHECK de storefront_template aceita tudo o que o app oferece, mais casa e os 5 ids da C-2", () => {
    const sqlTemplates = listAfter(DRAFT, /check \(storefront_template in/);
    for (const template of STOREFRONT_TEMPLATES) expect(sqlTemplates, template).toContain(template);
    expect(sqlTemplates).toEqual(expect.arrayContaining(["casa", "infantil", "pets", "joias", "produto_unico", "atacado"]));
    expect(new Set(sqlTemplates).size, "sem id repetido").toBe(sqlTemplates.length);
  });

  it("cada opção de appearance_settings no SQL é exatamente a do contrato (3 ou 4 fontes, 3 formatos, 3 cantos)", () => {
    for (const [key, values] of Object.entries(APPEARANCE_SETTINGS_CONTRACT)) {
      const block = DRAFT.match(new RegExp(String.raw`appearance_settings ->> '${key}' in \(([^)]*)\)`));
      expect(block, key).not.toBeNull();
      expect([...block![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]), key).toEqual([...values]);
    }
    expect(APPEARANCE_SETTINGS_CONTRACT.font_pair.length).toBeGreaterThanOrEqual(3);
    expect(APPEARANCE_SETTINGS_CONTRACT.font_pair.length).toBeLessThanOrEqual(4);
  });

  it("as chaves conhecidas do SQL são as do contrato", () => {
    const keys = DRAFT.match(/appearance_settings - array\[([^\]]*)\]/)?.[1];
    expect([...(keys ?? "").matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual(Object.keys(APPEARANCE_SETTINGS_CONTRACT));
  });

  it("já é migration da janela 2 (não aplicada em produção) e o runner do e2e não a reaplica como rascunho", () => {
    expect(existsSync("supabase/migrations/20270102134000_storefront_appearance.sql")).toBe(true);
    expect(existsSync("docs/drafts/storefront-appearance.sql")).toBe(false);
    expect(readFileSync("tests/e2e/run-local-supabase-e2e.mjs", "utf8")).not.toContain("storefront-appearance");
  });
});
