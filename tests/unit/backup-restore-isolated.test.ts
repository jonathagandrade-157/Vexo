import { describe, expect, it } from "vitest";

// @ts-expect-error Operational Node entrypoints deliberately use .mjs.
import { assertEmptyRestoreTarget, compareInventories, inventoryDigest } from "../../scripts/backup/core.mjs";
// @ts-expect-error Operational Node entrypoints deliberately use .mjs.
import { exportConfiguration, exportReceipt } from "../../scripts/backup/export.mjs";
// @ts-expect-error Operational Node entrypoints deliberately use .mjs.
import { assertRealBundleRestoreApproval } from "../../scripts/backup/restore-lab.mjs";

const ref = "vqbiurnfqkjkrenigxzv";
const runId = "2026-12-12T00-00-00-000Z-11111111-1111-4111-8111-111111111111";
const inventory = {
  "auth.users": { rows: 7, digest: "a".repeat(32) },
  "public.orders": { rows: 10, digest: "b".repeat(32) },
};
const realManifest = { projectRef: ref, runId, exportComplete: true, vaultSecrets: 0, vaultEscrow: null, tableInventory: inventory };
const approval = {
  BACKUP_RESTORE_REAL_BUNDLE: "1", BACKUP_RESTORE_APPROVED_RUN_ID: runId,
  BACKUP_RESTORE_APPROVED_SOURCE_REF: ref, BACKUP_APPROVAL_REFERENCE: "fixture approval, not real authorization",
};

describe("real bundle restore approval", () => {
  it("keeps synthetic bundles on the synthetic path", () => {
    expect(assertRealBundleRestoreApproval({ ...realManifest, projectRef: "local" }, {})).toBe(false);
  });

  it("refuses a hosted bundle without the exact run, source and approval reference", () => {
    expect(() => assertRealBundleRestoreApproval(realManifest, {})).toThrow(/refuses hosted-project data/);
    expect(() => assertRealBundleRestoreApproval(realManifest, { ...approval, BACKUP_RESTORE_APPROVED_RUN_ID: "other-run" })).toThrow(/exact run/);
    expect(() => assertRealBundleRestoreApproval(realManifest, { ...approval, BACKUP_RESTORE_APPROVED_SOURCE_REF: "abcdefghijklmnopqrst" })).toThrow(/exact run/);
    expect(() => assertRealBundleRestoreApproval(realManifest, { ...approval, BACKUP_APPROVAL_REFERENCE: " " })).toThrow(/approval reference/);
    expect(assertRealBundleRestoreApproval(realManifest, approval)).toBe(true);
  });

  it("never restores Vault ciphertext or a bundle without a verifiable inventory", () => {
    expect(() => assertRealBundleRestoreApproval({ ...realManifest, vaultSecrets: 1 }, approval)).toThrow(/Vault/);
    expect(() => assertRealBundleRestoreApproval({ ...realManifest, tableInventory: undefined }, approval)).toThrow(/inventory/);
  });

  it("limits a real-bundle restore to an empty isolated loopback target", () => {
    const markers = { BACKUP_RESTORE_ISOLATED: "1", BACKUP_RESTORE_REAL_BUNDLE: "1" };
    const source = `postgresql://postgres:fixture@db.${ref}.supabase.co:5432/postgres`;
    const target = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
    expect(() => assertEmptyRestoreTarget(source, source, {}, markers, { realBundle: true })).toThrow(/source database/);
    expect(() => assertEmptyRestoreTarget(source, `postgresql://postgres:x@db.abcdefghijklmnopqrst.supabase.co:5432/postgres`, {}, markers, { realBundle: true })).toThrow(/loopback/);
    expect(() => assertEmptyRestoreTarget(source, target, {}, { BACKUP_RESTORE_ISOLATED: "1" }, { realBundle: true })).toThrow(/markers/);
    expect(() => assertEmptyRestoreTarget(source, target, {}, { ...markers, BACKUP_SYNTHETIC_ONLY: "1" }, { realBundle: true })).toThrow(/markers/);
    expect(() => assertEmptyRestoreTarget(source, target, { "auth.users": 3 }, markers, { realBundle: true })).toThrow(/contains/);
    expect(() => assertEmptyRestoreTarget(source, target, { "auth.users": 0 }, markers, { realBundle: true })).not.toThrow();
    // Real markers never satisfy the synthetic path.
    expect(() => assertEmptyRestoreTarget(source, target, {}, markers)).toThrow(/synthetic/);
  });
});

describe("restore inventory comparison", () => {
  it("matches identical inventories regardless of key order", () => {
    const reordered = { "public.orders": inventory["public.orders"], "auth.users": inventory["auth.users"] };
    expect(inventoryDigest(reordered)).toBe(inventoryDigest(inventory));
    expect(compareInventories(inventory, { ...reordered, "public.extra": { rows: 1, digest: "c".repeat(32) } }))
      .toEqual({ tablesCompared: 2, rowsCompared: 17, matches: true, mismatches: [] });
  });

  it("reports missing tables, count drift and content drift without row data", () => {
    const result = compareInventories(inventory, {
      "public.orders": { rows: 9, digest: "b".repeat(32) },
    });
    expect(result.matches).toBe(false);
    expect(result.mismatches).toEqual([
      { table: "auth.users", reason: "missing" },
      { table: "public.orders", reason: "rows", expected: 10, actual: 9 },
    ]);
    const content = compareInventories(inventory, { ...inventory, "auth.users": { rows: 7, digest: "f".repeat(32) } });
    expect(content.mismatches).toEqual([{ table: "auth.users", reason: "content" }]);
    expect(inventoryDigest({ ...inventory, "auth.users": { rows: 7, digest: "f".repeat(32) } })).not.toBe(inventoryDigest(inventory));
  });
});

describe("export record", () => {
  const hostedEnv = {
    BACKUP_SOURCE_PROJECT_REF: ref, BACKUP_SOURCE_DATABASE_URL: `postgresql://postgres:fixture@db.${ref}.supabase.co:5432/postgres`,
    BACKUP_SOURCE_API_URL: `https://${ref}.supabase.co`, BACKUP_SOURCE_SECRET_KEY: "sb_secret_fixture",
    BACKUP_OUTPUT_DIR: "/tmp/vexo-backup-fixture", BACKUP_AGE_RECIPIENT: "age1fixture", BACKUP_DESTINATION: "s3://private-fixture/vexo",
    BACKUP_RELEASE_COMMIT: "c03cca3700f36ae542f4e957edff4d9af1f74eac", BACKUP_APPROVED_PROJECT_REF: ref,
    BACKUP_APPROVED_DESTINATION: "s3://private-fixture/vexo", BACKUP_APPROVAL_REFERENCE: "fixture approval, not real authorization",
  };

  it("requires a named operator for hosted exports and never accepts an e-mail address", () => {
    expect(() => exportConfiguration(hostedEnv)).toThrow(/BACKUP_OPERATOR/);
    expect(() => exportConfiguration({ ...hostedEnv, BACKUP_OPERATOR: "owner@example.test" })).toThrow(/BACKUP_OPERATOR/);
    const config = exportConfiguration({ ...hostedEnv, BACKUP_OPERATOR: "Proprietário VEXO" });
    expect(config).toMatchObject({ operator: "Proprietário VEXO", approvalReference: "fixture approval, not real authorization" });
  });

  it("builds a receipt with aggregates and hashes only", () => {
    const manifest = {
      formatVersion: 2, runId, projectRef: ref, releaseCommit: hostedEnv.BACKUP_RELEASE_COMMIT, toolCommit: "d".repeat(40),
      nodeVersion: "v22.0.0", operator: "Proprietário VEXO", approvalReference: "fixture approval", destination: "s3://private-fixture/vexo",
      startedAt: "2026-12-12T00:00:00.000Z", finishedAt: "2026-12-12T00:05:00.000Z", databaseVersion: "170006", nativeClient: "pg_dump 17",
      migrations: ["20261026210716", "20261107123000"], tableInventory: inventory, vaultSecrets: 0, vaultEscrow: null, exportComplete: true,
      objects: [{ bucket: "product-media", path: "tenant-secret/customer-photo.png", filename: "object-abc.age" }],
      components: [
        { kind: "data", filename: "data.sql.age", plaintextBytes: 100, plaintextSha256: "1".repeat(64), ciphertextBytes: 80, ciphertextSha256: "2".repeat(64) },
        { kind: "storage-object", filename: "object-abc.age", plaintextBytes: 50, plaintextSha256: "3".repeat(64), ciphertextBytes: 60, ciphertextSha256: "4".repeat(64) },
      ],
    };
    const receipt = exportReceipt(manifest, { ciphertextSha256: "5".repeat(64) });
    expect(receipt).toMatchObject({
      runId, operator: "Proprietário VEXO", migrations: { count: 2, last: "20261107123000" },
      tables: { count: 2, rows: 17, inventorySha256: inventoryDigest(inventory) },
      storage: { objects: 1, plaintextBytes: 50 }, manifestCiphertextSha256: "5".repeat(64),
      remoteCiphertextVerified: false, restoreValidated: false,
    });
    const serialized = JSON.stringify(receipt);
    for (const forbidden of ["customer-photo", "tenant-secret", "product-media", "public.orders", "auth.users", "1".repeat(64), "object-abc"]) {
      expect(serialized).not.toContain(forbidden);
    }
  });
});
