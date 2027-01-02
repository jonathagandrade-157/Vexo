import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { hasIcon } from "@/components/ui/icon";

/**
 * JON-266 — nome de ícone sem entrada no mapa vira um círculo vazio, em silêncio. Esta trava lê o código e exige que todo
 * nome literal usado como ícone exista em `components/ui/icon.tsx`: em `<Icon name="…">` (inclusive as duas pontas de um
 * ternário), em `icon: "…"` / `icon="…"` e nas tabelas `*ICON*` (nome do ícone por chave).
 */
function sourceFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "app", "components", "features"], { encoding: "utf8" });
  return out.split("\n").filter((file) => /\.tsx?$/.test(file));
}

const NAME = /^[a-z][a-z0-9_]*$/;

function iconNamesIn(source: string): string[] {
  const names = new Set<string>();
  const add = (candidate: string | undefined) => {
    if (candidate && NAME.test(candidate)) names.add(candidate);
  };
  for (const m of source.matchAll(/<Icon\b[^>]*?\bname=(?:"([^"]+)"|\{((?:[^{}]|\{[^{}]*\})*)\})/g)) {
    if (m[1]) add(m[1]);
    else for (const q of (m[2] ?? "").matchAll(/(?:^|[?:])\s*"([a-z][a-z0-9_]*)"/g)) add(q[1]);
  }
  for (const m of source.matchAll(/\bicon(?:Name)?\s*[:=]\s*\{?\s*"([a-z][a-z0-9_]*)"/g)) add(m[1]);
  for (const m of source.matchAll(/\b[A-Za-z_]*ICONS?\b[^=\n]*=\s*\{([^}]*)\}/g)) {
    for (const q of (m[1] ?? "").matchAll(/:\s*"([a-z][a-z0-9_]*)"/g)) add(q[1]);
  }
  return [...names];
}

describe("nomes de ícone", () => {
  it("todo nome literal usado como ícone existe no mapa do <Icon>", () => {
    const missing: string[] = [];
    for (const file of sourceFiles()) {
      for (const name of iconNamesIn(readFileSync(file, "utf8"))) {
        if (!hasIcon(name)) missing.push(`${file}: ${name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("o leitor acha os nomes (se achar zero, a trava não está vendo nada)", () => {
    const found = new Set(sourceFiles().flatMap((file) => iconNamesIn(readFileSync(file, "utf8"))));
    expect(found.size).toBeGreaterThan(80);
    expect(found.has("local_shipping")).toBe(true);
  });
});
