import { resolve, join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";

import { createClient } from "@supabase/supabase-js";

import { assertEmptyRestoreTarget, assertSafeArtifactName, compareInventories, decryptStream, hashFile, inventoryDigest, LOOPBACK, pgEnvironment, silentProcess, tableInventory } from "./core.mjs";
import { connectDatabase } from "./export.mjs";

export async function readEncryptedJson(path, identity, expectedCiphertextHash) {
  if (!/^[a-f0-9]{64}$/.test(expectedCiphertextHash ?? "") || await hashFile(path) !== expectedCiphertextHash) {
    throw new Error("Encrypted manifest does not match the separately recorded trusted receipt.");
  }
  const chunks = [];
  let bytes = 0;
  await decryptStream(path, identity, new Writable({ write(chunk, _encoding, callback) {
    bytes += chunk.length;
    if (bytes > 50 * 1024 * 1024) return callback(new Error("Manifest exceeds the reviewable size bound."));
    chunks.push(chunk); callback();
  } }));
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * A real (hosted-project) bundle may be restored only when the operator
 * approved that exact run and source, into an isolated loopback target. It
 * never restores Vault ciphertext: that needs the separate root-key copy.
 */
export function assertRealBundleRestoreApproval(manifest, env) {
  if (manifest.projectRef === "local") return false;
  if (env.BACKUP_RESTORE_REAL_BUNDLE !== "1" || env.BACKUP_RESTORE_APPROVED_RUN_ID !== manifest.runId ||
      env.BACKUP_RESTORE_APPROVED_SOURCE_REF !== manifest.projectRef || !env.BACKUP_APPROVAL_REFERENCE?.trim()) {
    throw new Error("This restore refuses hosted-project data unless that exact run, source and approval reference are recorded for an isolated restore.");
  }
  if (Number(manifest.vaultSecrets) > 0 || manifest.vaultEscrow) {
    throw new Error("Bundle carries Vault ciphertext; use the separately approved root-key recovery procedure.");
  }
  if (!manifest.tableInventory) throw new Error("Bundle predates the verifiable table inventory; export again before a restore test.");
  return true;
}

export async function restoreSyntheticDatabase({ directory, identity, expectedManifestHash, sourceDatabaseUrl, targetDatabaseUrl, env = process.env }) {
  const manifest = await readEncryptedJson(join(directory, "manifest.json.age"), identity, expectedManifestHash);
  if (manifest.exportComplete !== true) throw new Error("Incomplete bundle; restore not started.");
  const realBundle = assertRealBundleRestoreApproval(manifest, env);
  // Reject source aliases and non-loopback targets BEFORE connecting.
  assertEmptyRestoreTarget(sourceDatabaseUrl, targetDatabaseUrl, {}, env, { realBundle });
  const { database } = await connectDatabase({ databaseUrl: targetDatabaseUrl });
  let targetHasMigrationHistory = false;
  let targetHasManagedRoles = false;
  try {
    const appTables = (await database.query("select count(*) as count from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'r' and n.nspname in ('public','private')")).rows[0].count;
    const counts = { appTables };
    const managedRoles = ["anon", "authenticated", "authenticator", "service_role", "supabase_admin"];
    const managedRoleCount = (await database.query("select count(*)::int as count from pg_roles where rolname = any($1::text[])", [managedRoles])).rows[0].count;
    targetHasManagedRoles = managedRoleCount === managedRoles.length;
    for (const table of ["auth.users", "storage.objects", "storage.buckets", "vault.secrets", "supabase_migrations.schema_migrations"]) {
      const exists = (await database.query("select to_regclass($1) as name", [table])).rows[0].name;
      counts[table] = exists ? (await database.query(`select count(*) as count from ${table}`)).rows[0].count : 0;
      if (table === "supabase_migrations.schema_migrations") targetHasMigrationHistory = Boolean(exists);
    }
    const occupied = Object.entries(counts).filter(([, count]) => Number(count) !== 0);
    if (occupied.length) throw new Error(`Synthetic restore target preflight not empty: ${occupied.map(([name, count]) => `${name}=${count}`).join(",")}`);
    assertEmptyRestoreTarget(sourceDatabaseUrl, targetDatabaseUrl, counts, env, { realBundle });
  } finally { await database.end(); }

  const required = ["roles", "schema", "history-schema", "vault-data", "data", "history-data"];
  const allComponents = required.map((kind) => {
    const records = manifest.components.filter((entry) => entry.kind === kind);
    if (records.length !== 1) throw new Error("Incomplete or ambiguous database bundle.");
    const record = records[0];
    assertSafeArtifactName(record.filename);
    return record;
  });
  for (const record of allComponents) {
    if (await hashFile(join(directory, record.filename)) !== record.ciphertextSha256) throw new Error("Encrypted component hash mismatch; restore not started.");
  }
  // A Supabase stack initializes protected roles and may initialize the
  // migration table independently. Reuse each managed structure only when it
  // is actually present; a raw PostgreSQL laboratory restores both.
  const components = allComponents.filter((record) => {
    if (record.kind === "roles") return !targetHasManagedRoles;
    if (record.kind === "history-schema") return !targetHasMigrationHistory;
    if (record.kind === "vault-data") return manifest.vaultSecrets > 0;
    return true;
  });
  const psql = silentProcess("psql", ["--no-psqlrc", "--quiet", "--set", "ON_ERROR_STOP=1", "--set", "VERBOSITY=sqlstate", "--single-transaction", "--file", "-"], {
    env: pgEnvironment(targetDatabaseUrl),
    reportSqlState: true,
  });
  let lastComponent = "preflight";
  psql.child.stdout.setEncoding("utf8");
  psql.child.stdout.on("data", (chunk) => {
    for (const match of chunk.matchAll(/VEXO_RESTORE_COMPONENT_([a-z-]+)/g)) lastComponent = match[1];
  });
  try {
    for (const record of components) {
      psql.child.stdin.write(`\\echo VEXO_RESTORE_COMPONENT_${record.kind}\n`);
      const verified = await decryptStream(join(directory, record.filename), identity, psql.child.stdin, { end: false });
      if (verified.plaintextSha256 !== record.plaintextSha256 || verified.plaintextBytes !== record.plaintextBytes) {
        throw new Error("Decrypted component differs from the trusted manifest; transaction will roll back.");
      }
      psql.child.stdin.write("\n");
    }
    psql.child.stdin.end();
    await psql.done;
  } catch (error) {
    const pipeClosed = new Set(["EPIPE", "ERR_STREAM_DESTROYED", "ERR_STREAM_PREMATURE_CLOSE"]).has(error.code);
    const cause = pipeClosed ? await psql.done.catch((processError) => processError) : error;
    if (!pipeClosed) psql.child.kill();
    throw new Error(`Synthetic restore failed in ${lastComponent}: ${cause.message}`);
  }
  return { runId: manifest.runId, syntheticDatabaseRestored: !realBundle, realBundleRestoredInIsolation: realBundle, reusedManagedRoles: targetHasManagedRoles,
    reusedMigrationHistorySchema: targetHasMigrationHistory, productionRecoveryValidated: false,
    limitations: ["Managed Auth/provider configuration", "Actual Supabase root-key transfer", "Storage service restore", "Real backup destination and retention"] };
}

/**
 * Compares the restored loopback database with the inventory sealed in the
 * manifest (same snapshot as the dumps). Run it right after the database
 * restore and BEFORE re-uploading Storage objects, which rewrites
 * storage.objects rows. Reports table names and counts only, never rows.
 */
export async function verifyRestoredDatabase({ directory, identity, expectedManifestHash, targetDatabaseUrl }) {
  if (!LOOPBACK.has(new URL(targetDatabaseUrl).hostname)) throw new Error("Restore verification only reads an isolated loopback database.");
  const manifest = await readEncryptedJson(join(directory, "manifest.json.age"), identity, expectedManifestHash);
  if (!manifest.tableInventory) throw new Error("Bundle has no table inventory to verify against.");
  const { database } = await connectDatabase({ databaseUrl: targetDatabaseUrl });
  let restored;
  let migrations;
  try {
    await database.query("begin transaction isolation level repeatable read read only");
    restored = await tableInventory(database);
    migrations = (await database.query("select version from supabase_migrations.schema_migrations order by version")).rows.map((row) => row.version);
  } finally {
    await database.query("rollback").catch(() => {});
    await database.end();
  }
  const comparison = compareInventories(manifest.tableInventory, restored);
  const migrationsMatch = JSON.stringify(migrations) === JSON.stringify(manifest.migrations);
  return { runId: manifest.runId, ...comparison, migrationsMatch, migrations: migrations.length,
    expectedInventorySha256: inventoryDigest(manifest.tableInventory),
    verified: comparison.matches && migrationsMatch };
}

/**
 * Decrypts every Storage object, checks it against the manifest and, when
 * a loopback Storage API is given, uploads it there. Paths, names and
 * provider diagnostics are never reported.
 */
export async function restoreStorageObjects({ directory, identity, expectedManifestHash, apiUrl, secretKey, upload = true }) {
  const manifest = await readEncryptedJson(join(directory, "manifest.json.age"), identity, expectedManifestHash);
  if (upload && !LOOPBACK.has(new URL(apiUrl).hostname)) throw new Error("Objects are restored only to an isolated loopback Storage API.");
  const storage = upload ? createClient(apiUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  let verified = 0;
  let uploaded = 0;
  let bytes = 0;
  for (const object of manifest.objects) {
    assertSafeArtifactName(object.filename);
    const component = manifest.components.find((entry) => entry.filename === object.filename);
    if (!component || await hashFile(join(directory, object.filename)) !== component.ciphertextSha256) throw new Error("Encrypted object does not match the manifest.");
    const chunks = [];
    const plain = await decryptStream(join(directory, object.filename), identity, new Writable({ write(chunk, _encoding, callback) { chunks.push(chunk); callback(); } }));
    if (plain.plaintextSha256 !== component.plaintextSha256 || plain.plaintextBytes !== component.plaintextBytes) throw new Error("Decrypted object differs from the manifest.");
    verified += 1;
    bytes += plain.plaintextBytes;
    if (storage) {
      const { error } = await storage.storage.from(object.bucket).upload(object.path, Buffer.concat(chunks), { contentType: object.metadata?.mimetype, upsert: true });
      if (error) throw new Error("Restored object upload failed; path withheld.");
      uploaded += 1;
    }
  }
  return { runId: manifest.runId, objects: manifest.objects.length, verified, uploaded, plaintextBytes: bytes,
    verifiedAll: verified === manifest.objects.length && (!upload || uploaded === manifest.objects.length) };
}

const SAFE_GUARD_MESSAGES = [
  "This restore refuses hosted-project data", "Bundle carries Vault ciphertext", "Bundle predates the verifiable table inventory",
  "Bundle has no table inventory", "Restore verification only reads", "Objects are restored only", "Isolated real-bundle restore markers",
  "Isolated synthetic restore markers", "Restore must never target", "Automated restore is limited", "Restore target contains",
  "Encrypted manifest does not match", "Incomplete bundle", "Encrypted object does not match", "Decrypted object differs", "Restored object upload failed",
  "Incomplete or ambiguous database bundle", "Encrypted component hash mismatch",
];

async function main() {
  if (!process.argv.includes("--execute")) {
    console.log(JSON.stringify({ mode: "plan-only", targetLoopbackOnly: true,
      phases: ["--execute (database)", "--execute --verify (compare with sealed inventory)", "--execute --objects [--check-only]"],
      requiredNames: ["BACKUP_BUNDLE_DIR", "BACKUP_AGE_IDENTITY_FILE", "BACKUP_EXPECTED_MANIFEST_SHA256", "BACKUP_SOURCE_DATABASE_URL", "BACKUP_TARGET_DATABASE_URL", "BACKUP_RESTORE_ISOLATED"],
      syntheticNames: ["BACKUP_SYNTHETIC_ONLY"],
      realBundleNames: ["BACKUP_RESTORE_REAL_BUNDLE", "BACKUP_RESTORE_APPROVED_RUN_ID", "BACKUP_RESTORE_APPROVED_SOURCE_REF", "BACKUP_APPROVAL_REFERENCE"],
      objectNames: ["BACKUP_TARGET_API_URL", "BACKUP_TARGET_SECRET_KEY"] }));
    return;
  }
  const env = process.env;
  const common = { directory: env.BACKUP_BUNDLE_DIR, identity: env.BACKUP_AGE_IDENTITY_FILE, expectedManifestHash: env.BACKUP_EXPECTED_MANIFEST_SHA256 };
  if (process.argv.includes("--verify")) {
    const result = await verifyRestoredDatabase({ ...common, targetDatabaseUrl: env.BACKUP_TARGET_DATABASE_URL });
    console.log(JSON.stringify(result));
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (process.argv.includes("--objects")) {
    const result = await restoreStorageObjects({ ...common, apiUrl: env.BACKUP_TARGET_API_URL, secretKey: env.BACKUP_TARGET_SECRET_KEY,
      upload: !process.argv.includes("--check-only") });
    console.log(JSON.stringify(result));
    if (!result.verifiedAll) process.exitCode = 1;
    return;
  }
  const result = await restoreSyntheticDatabase({ directory: env.BACKUP_BUNDLE_DIR, identity: env.BACKUP_AGE_IDENTITY_FILE,
    expectedManifestHash: env.BACKUP_EXPECTED_MANIFEST_SHA256, sourceDatabaseUrl: env.BACKUP_SOURCE_DATABASE_URL,
    targetDatabaseUrl: env.BACKUP_TARGET_DATABASE_URL, env });
  console.log(JSON.stringify(result));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const safe = /^Synthetic restore failed in [a-z-]+: psql failed \(exit \d+; SQLSTATE [0-9A-Z,]+\); raw output withheld\.$/.test(error.message) ||
      /^Synthetic restore target preflight not empty: (?:[a-z._]+=[0-9]+,?)+$/.test(error.message) ||
      // Guard refusals written in this repository: no value, path or row.
      SAFE_GUARD_MESSAGES.some((prefix) => error.message.startsWith(prefix));
    const frame = error.stack?.match(/restore-lab\.mjs:(\d+):\d+/);
    console.error(safe ? error.message : frame ? `Synthetic restore failed at restore-lab line ${frame[1]}; raw output withheld.` : "Isolated restore failed; sensitive output withheld. Do not promote a release on this result.");
    process.exitCode = 1;
  });
}
