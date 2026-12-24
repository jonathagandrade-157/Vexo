#!/usr/bin/env node
/**
 * Fronteira entre as migrations que a produção JÁ tem e as que o release
 * aplicará. A linha de base foi conferida somente leitura na lista de
 * migrations do projeto de produção (vqbiurnfqkjkrenigxzv) em 2026-12-23 e
 * 2026-12-24: 128 registros, último `20261107123000`, na mesma sequência
 * dos 128 primeiros arquivos de supabase/migrations. (A base anterior, 123
 * até `20261026210716`, ficou velha quando as cinco correções de 27/10 e
 * 07/11 foram aplicadas.) Reconfirme antes do GO (runbook
 * controlled-release.md): se a produção tiver mudado, este valor e o
 * roteiro precisam ser revistos.
 *
 * Uso:
 *   node scripts/operations/release-migrations.mjs list
 *   node scripts/operations/release-migrations.mjs stage-production <dir>
 *     move as pendentes para <dir>, deixando supabase/migrations no estado
 *     exato da produção (usado pela homologação de rollout)
 *   node scripts/operations/release-migrations.mjs restore <dir>
 */
import { mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const PRODUCTION_LAST_APPLIED = "20261107123000";
export const PRODUCTION_APPLIED_COUNT = 128;

const migrationsDir = fileURLToPath(new URL("../../supabase/migrations/", import.meta.url));

export function migrationFiles(dir = migrationsDir) {
  return readdirSync(dir).filter((name) => /^\d{14}_.+\.sql$/.test(name)).sort();
}

/** Versões (14 dígitos), na ordem de aplicação. */
export function migrationVersions(files = migrationFiles()) {
  return files.map((name) => name.slice(0, 14));
}

export function splitMigrations(files = migrationFiles()) {
  const applied = files.filter((name) => name.slice(0, 14) <= PRODUCTION_LAST_APPLIED);
  const pending = files.filter((name) => name.slice(0, 14) > PRODUCTION_LAST_APPLIED);
  return { applied, pending };
}

function main() {
  const [command, target] = process.argv.slice(2);
  const { applied, pending } = splitMigrations();
  if (applied.length !== PRODUCTION_APPLIED_COUNT || applied.at(-1)?.slice(0, 14) !== PRODUCTION_LAST_APPLIED) {
    throw new Error(`Expected ${PRODUCTION_APPLIED_COUNT} migrations already in production ending at ${PRODUCTION_LAST_APPLIED}, found ${applied.length} locally.`);
  }
  if (command === "list") {
    console.log(`Production baseline: ${applied.length} migrations, last ${PRODUCTION_LAST_APPLIED}.`);
    console.log(`Pending, in apply order (${pending.length}):`);
    for (const name of pending) console.log(`  ${name}`);
    return;
  }
  if (!target) throw new Error("A staging directory is required.");
  if (command === "stage-production") {
    mkdirSync(target, { recursive: true });
    for (const name of pending) renameSync(join(migrationsDir, name), join(target, name));
    console.log(`Staged ${pending.length} pending migrations; supabase/migrations now matches production (${applied.length}).`);
    return;
  }
  if (command === "restore") {
    const staged = migrationFiles(target);
    for (const name of staged) renameSync(join(target, name), join(migrationsDir, name));
    console.log(`Restored ${staged.length} pending migrations.`);
    return;
  }
  throw new Error(`Unknown command: ${command}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
