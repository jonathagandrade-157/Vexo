import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error Operational Node entrypoint deliberately uses .mjs.
import { migrationFiles, migrationVersions, PRODUCTION_APPLIED_COUNT, PRODUCTION_LAST_APPLIED, splitMigrations } from "../../scripts/operations/release-migrations.mjs";

/**
 * A publicação do banco é uma janela só: tudo o que a produção ainda não tem
 * entra numa única passada, na ordem dos nomes. Esta trava impede que uma
 * migration nova entre sem que o roteiro e a janela sejam revistos, e que o
 * runbook volte a falar em duas janelas com contagens que já não valem.
 */
const RUNBOOK = readFileSync(path.join(process.cwd(), "docs/runbooks/controlled-release.md"), "utf8");
const WINDOW = { pending: 39, total: 167, first: "20261214120000", last: "20261227140000" };

describe("janela única de migrations do release", () => {
  const files = migrationFiles();
  const { applied, pending } = splitMigrations(files);

  it("a base da produção é a sequência dos primeiros arquivos", () => {
    expect(applied).toHaveLength(PRODUCTION_APPLIED_COUNT);
    expect(applied.at(-1)?.slice(0, 14)).toBe(PRODUCTION_LAST_APPLIED);
  });

  it("as pendentes são exatamente as 39 conhecidas, de 128 a 167", () => {
    expect(pending).toHaveLength(WINDOW.pending);
    expect(files).toHaveLength(WINDOW.total);
    expect(pending[0].slice(0, 14)).toBe(WINDOW.first);
    expect(pending.at(-1)?.slice(0, 14)).toBe(WINDOW.last);
  });

  it("as versões são únicas e estritamente crescentes", () => {
    const versions = migrationVersions(files);
    expect(new Set(versions).size).toBe(versions.length);
    expect([...versions].sort()).toEqual(versions);
  });

  it("o runbook descreve a janela única com as mesmas contagens", () => {
    expect(RUNBOOK).toContain(`| Migrations do release | **${pending.length}**`);
    expect(RUNBOOK).toContain(`Total no repositório: **${files.length}**`);
    expect(RUNBOOK).toContain(`\`${PRODUCTION_LAST_APPLIED}\``);
    expect(RUNBOOK).toContain(`\`${WINDOW.last}\``);
    // Uma janela só: nenhuma das duas janelas antigas (28 e 11) sobrevive no roteiro.
    expect(RUNBOOK).not.toMatch(/janela própria/);
    expect(RUNBOOK).not.toMatch(/Aplicar as 28 migrations/);
  });
});
