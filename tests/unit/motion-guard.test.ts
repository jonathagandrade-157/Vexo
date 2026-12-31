import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * JON-266 (parte B) — trava do movimento do Only Seller (docs/design/only-seller-design.md, seção Movimento).
 *
 * Durações e curvas vêm só dos tokens `--dur-*` e `--ease-*` de `app/globals.css`. Em `app/`, `components/` e
 * `features/` nada solta `duration-150`, `ease-out`, `cubic-bezier(...)`, `300ms` ou `transition-all`.
 */

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.(tsx?|css)$/.test(name)) out.push(rel);
  }
  return out;
}

const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const SOURCES = [...walk("app"), ...walk("components"), ...walk("features")].filter(
  (f) => f !== "app/globals.css" && !f.startsWith("components/brand/logo-geometry"),
);
const GLOBALS = read("app/globals.css");

const LOOSE: Record<string, RegExp> = {
  "duração solta (duration-150, duration-[…])": /(?<![\w-])(?:duration|delay)-(?:\d|\[)/,
  "curva solta (ease-out, ease-[…])": /(?<![\w-])ease-(?:linear|in|out|in-out|\[)/,
  "cubic-bezier fora do token": /cubic-bezier\(/,
  "milissegundos soltos": /(?<![\w.])\d+(?:\.\d+)?ms\b/,
  "transition-all": /(?<![\w-])transition-all(?![\w-])/,
};

describe("movimento: só pelos tokens", () => {
  for (const [label, re] of Object.entries(LOOSE)) {
    it(`sem ${label} em app/, components/ e features/`, () => {
      const hits = SOURCES.filter((f) => re.test(read(f)));
      expect(hits).toEqual([]);
    });
  }

  it("animate- só gira (carregando), pulsa (esqueleto) ou desliga", () => {
    const bad = SOURCES.flatMap((f) =>
      [...read(f).matchAll(/(?<![\w-])animate-([\w[\]-]+)/g)]
        .filter((m) => !["spin", "pulse", "none"].includes(m[1] ?? ""))
        .map((m) => `${f}: animate-${m[1]}`),
    );
    expect(bad).toEqual([]);
  });

  it("globals.css declara os tokens e não solta ms nem curva fora deles", () => {
    for (const token of ["--dur-exit", "--dur-press", "--dur-state", "--dur-dialog", "--dur-enter", "--dur-slow", "--ease-out", "--ease-in-out"]) {
      expect(GLOBALS).toContain(`${token}:`);
    }
    // Fora dos tokens e dos blocos de movimento reduzido (onde 0,01 ms é "instantâneo") nada solta ms nem curva.
    const withoutTokens = GLOBALS.replace(/:root \{\s*--dur-exit[^}]*\}/, "").replace(
      /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}\n/g,
      "",
    );
    expect(withoutTokens).not.toMatch(/cubic-bezier\(/);
    expect(withoutTokens).not.toMatch(/(?<![\w.-])\d+(?:\.\d+)?ms\b/);
    expect(withoutTokens).not.toMatch(/(?<![\w-])ease-(?:in|out|in-out|linear)\b(?!\))/);
  });

  it("saída mais rápida que entrada e nada acima de 300 ms", () => {
    const ms = (name: string) => Number(GLOBALS.match(new RegExp(`${name}:\\s*(\\d+)ms`))?.[1] ?? Number.NaN);
    expect(ms("--dur-exit")).toBeLessThan(ms("--dur-enter"));
    expect(ms("--dur-dialog")).toBeLessThanOrEqual(250);
    expect(ms("--dur-enter")).toBeLessThanOrEqual(250);
    for (const t of ["exit", "press", "state", "dialog", "enter", "slow"]) {
      expect(ms(`--dur-${t}`)).toBeLessThanOrEqual(300);
    }
  });

  it("movimento reduzido zera toda transição", () => {
    expect(GLOBALS).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*,\s*\*::before,\s*\*::after \{[^}]*transition-duration: 0\.01ms !important/);
  });

  it("nenhum :hover solto em globals.css (hover só com mouse)", () => {
    const outside = GLOBALS.replace(/@media \(hover: hover\) \{[\s\S]*?\n\}\n/g, "");
    expect(outside).not.toMatch(/:hover/);
  });
});
