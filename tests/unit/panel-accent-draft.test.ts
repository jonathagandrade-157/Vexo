import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { ACCENT_PRESET_IDS, PLATFORM_ACCENT_KEYS } from "@/features/theme/accent";

/**
 * JON-266 J-2 — os rascunhos `panel-accent.sql` (paleta da loja) e `platform-settings.sql` (padrão da plataforma) só conferem o
 * FORMATO no banco; a lista de paletas é do código. Este teste garante que nenhuma paleta do código é recusada pelo banco
 * e que as chaves da plataforma são as mesmas nos dois lados.
 */
const STORE_SQL = readFileSync("supabase/migrations/20270102135000_panel_accent.sql", "utf8");
const PLATFORM_SQL = readFileSync("supabase/migrations/20270102121000_platform_settings.sql", "utf8");

function shapeRegex(sql: string, anchor: RegExp): RegExp {
  const m = sql.match(anchor);
  if (!m) throw new Error(`regra de formato não encontrada: ${anchor}`);
  return new RegExp(m[1]!);
}

describe("rascunhos da paleta (J-2)", () => {
  const storeShape = shapeRegex(STORE_SQL, /panel_accent ~ '([^']+)'/);
  const platformShape = shapeRegex(PLATFORM_SQL, /value ~ '([^']+)'/);

  it("toda paleta do código e `store` cabem no formato aceito pelo banco (loja e plataforma)", () => {
    for (const id of [...ACCENT_PRESET_IDS, "store"]) {
      expect(id, `loja: ${id}`).toMatch(storeShape);
      expect(id, `plataforma: ${id}`).toMatch(platformShape);
    }
  });

  it("o formato recusa o que não é id (maiúscula, espaço, ponto e vírgula, tags, vazio, longo demais)", () => {
    for (const bad of ["Red", "re d", "red;", "<b>", "", "a".repeat(17), "re", "red1"]) {
      expect(bad, bad).not.toMatch(storeShape);
      expect(bad, bad).not.toMatch(platformShape);
    }
  });

  it("as chaves da plataforma do código são exatamente as do CHECK do SQL", () => {
    const list = PLATFORM_SQL.match(/key in \(([^)]*)\)/)?.[1] ?? "";
    const sqlKeys = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
    expect(sqlKeys).toEqual(Object.values(PLATFORM_ACCENT_KEYS).sort());
  });

  it("a coluna da loja não entra no GRANT do anon e já é migration da janela 2 (não aplicada em produção)", () => {
    expect(STORE_SQL).not.toMatch(/grant\s+select\s*\(\s*panel_accent/i);
    expect(existsSync("supabase/migrations/20270102135000_panel_accent.sql")).toBe(true);
    expect(existsSync("docs/drafts/panel-accent.sql")).toBe(false);
    const runner = readFileSync("tests/e2e/run-local-supabase-e2e.mjs", "utf8");
    expect(runner).not.toContain("panel-accent");
  });
});
