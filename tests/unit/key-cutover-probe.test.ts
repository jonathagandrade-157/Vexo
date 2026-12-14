import { expect, it } from "vitest";

// @ts-expect-error Operational Node entrypoint deliberately uses .mjs.
import { verifyKeyCutover } from "../../scripts/operations/verify-key-cutover.mjs";

function fixtureJwt(claims: Record<string, string>): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", ...claims })}.fixture-signature`;
}

const config = { apiUrl: "http://127.0.0.1:54321", projectRef: "local", synthetic: true, mode: "after-revoke",
  publishableKey: "sb_publishable_fixture", secretKey: "sb_secret_fixture",
  legacyAnonKey: fixtureJwt({ role: "anon" }), legacyServiceKey: fixtureJwt({ role: "service_role" }) };
const hosted = { ...config, synthetic: false, apiUrl: "https://abcdefghijklmnopqrst.supabase.co", projectRef: "abcdefghijklmnopqrst",
  legacyAnonKey: fixtureJwt({ role: "anon", ref: "abcdefghijklmnopqrst" }),
  legacyServiceKey: fixtureJwt({ role: "service_role", ref: "abcdefghijklmnopqrst" }) };

it("does not claim revocation when the old privileged key still works", async () => {
  const result = await verifyKeyCutover(config, async (url: string, init: RequestInit) => {
    const key = (init.headers as Record<string, string>).apikey;
    return new Response(null, { status: key === config.publishableKey && url.includes("/carts") ? 403 : key === config.legacyAnonKey ? 401 : 200 });
  });
  expect(result.verified).toBe(false);
  expect(result.checks.find((check: { name: string }) => check.name === "legacy-privileged")).toMatchObject({ status: 200, expected: 401, passed: false });
  expect(JSON.stringify(result)).not.toContain("fixture-signature");
  expect(JSON.stringify(result)).not.toContain("sb_secret_fixture");
});

it("uses apikey for opaque keys and requires both legacy keys to fail", async () => {
  const result = await verifyKeyCutover(config, async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    expect(url).toMatch(/\?select=id&limit=0$/);
    const key = headers.apikey ?? "";
    if (key.startsWith("sb_")) expect(headers.Authorization).toBeUndefined();
    return new Response(null, { status: key.startsWith("eyJ") ? 401 : key === config.publishableKey && url.includes("/carts") ? 403 : 200 });
  });
  expect(result.verified).toBe(true);
  expect(result.checks).toHaveLength(5);
});

it("rejects mismatched origins before making any request", async () => {
  await expect(verifyKeyCutover({ ...config, synthetic: false, apiUrl: "https://unapproved.example" })).rejects.toThrow(/origin/);
});

it("accepts anonymous permission denial only while the same modern key reads the public catalog", async () => {
  const response = (url: string, init: RequestInit) => {
    const key = (init.headers as Record<string, string>).apikey;
    return Promise.resolve(new Response(null, { status: key === config.secretKey ? 200 : key === config.publishableKey && url.includes("/products") ? 200 : 401 }));
  };
  expect((await verifyKeyCutover(config, response)).verified).toBe(true);
  expect((await verifyKeyCutover(config, async () => new Response(null, { status: 401 }))).verified).toBe(false);
});

it("refuses legacy keys from another project, which would fake a revocation with 401", async () => {
  const fetcher = async () => new Response(null, { status: 401 });
  const otherProject = { ...hosted, legacyServiceKey: fixtureJwt({ role: "service_role", ref: "zzzzzzzzzzzzzzzzzzzz" }) };
  let requests = 0;
  await expect(verifyKeyCutover(otherProject, async () => { requests += 1; return fetcher(); })).rejects.toThrow(/approved project/);
  expect(requests).toBe(0);
});

it("refuses swapped or malformed legacy keys before any request", async () => {
  const swapped = { ...hosted, legacyAnonKey: hosted.legacyServiceKey, legacyServiceKey: hosted.legacyAnonKey };
  await expect(verifyKeyCutover(swapped, async () => new Response(null, { status: 200 }))).rejects.toThrow(/anon and service_role/);
  await expect(verifyKeyCutover({ ...hosted, legacyAnonKey: "eyJ.not-json.x" }, async () => new Response(null, { status: 200 }))).rejects.toThrow(/approved project/);
});

it("verifies a hosted revocation only with the approved project's original legacy keys", async () => {
  const result = await verifyKeyCutover(hosted, async (url: string, init: RequestInit) => {
    const key = (init.headers as Record<string, string>).apikey ?? "";
    expect(url.startsWith("https://abcdefghijklmnopqrst.supabase.co/rest/v1/")).toBe(true);
    return new Response(null, { status: key.startsWith("eyJ") ? 401 : key === hosted.publishableKey && url.includes("/carts") ? 401 : 200 });
  });
  expect(result.verified).toBe(true);
  expect(JSON.stringify(result)).not.toContain("fixture-signature");
});
