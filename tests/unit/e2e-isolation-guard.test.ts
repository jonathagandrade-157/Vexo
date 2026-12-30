import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * O job `e2e` do CI roda sem Supabase; só o `supabase-http` tem banco descartável.
 * Um spec que usa o banco e esquece a trava passa no segundo e quebra o primeiro.
 */
const DIR = path.join(process.cwd(), "tests/e2e");
const USES_DATABASE = /from "(?:\.\/local-[\w-]+|pg)"/;
const SKIPS_WITHOUT_DATABASE = /test\.skip\(\s*(?:process\.env\.E2E_ISOLATED_SUPABASE\s*!==\s*"1"|!isolated\b)/;

const specs = readdirSync(DIR)
  .filter((file) => file.endsWith(".spec.ts"))
  .map((file) => ({ file, source: readFileSync(path.join(DIR, file), "utf8") }));

describe("specs de navegador que usam o banco local", () => {
  it("encontra os specs que a regra precisa cobrir", () => {
    expect(specs.filter(({ source }) => USES_DATABASE.test(source)).length).toBeGreaterThan(20);
  });

  it("todos são pulados quando não há Supabase descartável", () => {
    const missing = specs.filter(({ source }) => USES_DATABASE.test(source) && !SKIPS_WITHOUT_DATABASE.test(source)).map(({ file }) => file);
    expect(missing).toEqual([]);
  });
});
