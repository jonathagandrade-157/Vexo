import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error Operational Node entrypoint deliberately uses .mjs.
import { migrationFiles, migrationVersions, PRODUCTION_APPLIED_COUNT, PRODUCTION_LAST_APPLIED, splitMigrations } from "../../scripts/operations/release-migrations.mjs";

/**
 * A publicação do banco é feita em janelas: tudo o que a produção ainda não tem entra numa única passada, na ordem dos
 * nomes. A 1ª janela (39 migrations, 128 → 167) está em produção desde 02/01/2027. Esta trava impede que uma migration
 * nova entre sem que a base da produção, o roteiro e a janela sejam revistos, e que o runbook volte a falar de uma
 * produção que já mudou.
 */
const RUNBOOK = readFileSync(path.join(process.cwd(), "docs/runbooks/controlled-release.md"), "utf8");
const WORKFLOW = readFileSync(path.join(process.cwd(), ".github/workflows/homologation.yml"), "utf8");
/** Produção depois da 1ª janela. Mude junto com o runbook e com `release-migrations.mjs` a cada nova janela. */
const PRODUCTION = { count: 167, last: "20261227140000", code: "de30276" };
/**
 * Migrations ainda não aplicadas em produção: a janela 2, promovida dos rascunhos em 02/01/2027 (nada aplicado em
 * produção; exige o GO do dono). Ordem de dependência, não alfabética: as três de entrega própria vêm em cadeia.
 */
const WINDOW = {
  pending: 15,
  first: "20270102120000",
  last: "20270102142000",
  names: [
    "k0_auth_lockout",
    "platform_settings",
    "bulk_import",
    "mfa",
    "logo_color",
    "master_domains",
    "platform_vault",
    "catalog_feed",
    "price_calculator",
    "abandoned_carts",
    "storefront_appearance",
    "panel_accent",
    "own_delivery_zones",
    "own_delivery_scheduling",
    "own_delivery_distance",
  ],
};

describe("janelas de migrations do release", () => {
  const files = migrationFiles();
  const { applied, pending } = splitMigrations(files);

  it("a base da produção é a sequência dos primeiros arquivos (167, última 20261227140000)", () => {
    expect(PRODUCTION_APPLIED_COUNT).toBe(PRODUCTION.count);
    expect(PRODUCTION_LAST_APPLIED).toBe(PRODUCTION.last);
    expect(applied).toHaveLength(PRODUCTION_APPLIED_COUNT);
    expect(applied.at(-1)?.slice(0, 14)).toBe(PRODUCTION_LAST_APPLIED);
  });

  it("as pendentes são exatamente as 15 conhecidas da janela 2, na ordem de dependência", () => {
    expect(pending).toHaveLength(WINDOW.pending);
    expect(files).toHaveLength(PRODUCTION.count + WINDOW.pending);
    expect(pending[0].slice(0, 14)).toBe(WINDOW.first);
    expect(pending.at(-1)?.slice(0, 14)).toBe(WINDOW.last);
    expect(pending.map((name: string) => name.slice(15, -4))).toEqual(WINDOW.names);
  });

  it("quem já virou migration saiu dos rascunhos (só o que não foi promovido fica em docs/drafts)", () => {
    for (const name of WINDOW.names) expect(existsSync(path.join(process.cwd(), `docs/drafts/${name.replaceAll("_", "-")}.sql`))).toBe(false);
  });

  it("as versões são únicas e estritamente crescentes", () => {
    const versions = migrationVersions(files);
    expect(new Set(versions).size).toBe(versions.length);
    expect([...versions].sort()).toEqual(versions);
  });

  it("o runbook descreve a produção de hoje com as mesmas contagens", () => {
    expect(RUNBOOK).toContain("## Produção depois da 1ª janela (02/01/2027)");
    expect(RUNBOOK).toContain(`| Código em produção | \`main\` \`${PRODUCTION.code}\``);
    expect(RUNBOOK).toContain(`| Banco de produção | **${PRODUCTION.count}** migrations, última \`${PRODUCTION.last}\``);
    expect(RUNBOOK).toContain(`| Migrations pendentes hoje no repositório | **${pending.length}**`);
    expect(RUNBOOK).toContain("## Janela 2 (promovida dos rascunhos, não aplicada)");
    for (const name of pending) expect(RUNBOOK).toContain(name.slice(0, -4));
  });

  it("a volta roda o código de produção de hoje, não o anterior", () => {
    expect(WORKFLOW).toMatch(new RegExp(`ref: ${PRODUCTION.code}[0-9a-f]{33}\\b`));
    expect(WORKFLOW).not.toContain("1630a293f2291e9570a22ed586b38a817471c19a");
    expect(WORKFLOW).toContain(`main ${PRODUCTION.code}`);
  });
});
