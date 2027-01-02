import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createClient } from "@supabase/supabase-js";
import pg from "pg";

import { verifyKeyCutover } from "../../scripts/operations/verify-key-cutover.mjs";

// This runner must never use a linked or hosted database, developer .env
// files, or external payment/email credentials. All rows are disposable.
const root = fileURLToPath(new URL("../../", import.meta.url));
for (const filename of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  if (existsSync(new URL(`../../${filename}`, import.meta.url))) {
    throw new Error(`Isolated E2E refuses to load ${filename}; use a clean checkout.`);
  }
}

let status;
try {
  status = JSON.parse(execFileSync("supabase", ["status", "--output", "json"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }));
} catch {
  throw new Error("Start the disposable local Supabase stack before running browser integration tests.");
}

function required(...names) {
  const value = names.map((name) => status[name]).find((candidate) => typeof candidate === "string" && candidate.length > 0);
  if (!value) throw new Error(`Local Supabase status is missing ${names.join(" or ")}.`);
  return value;
}

const apiUrl = required("API_URL");
const databaseUrl = required("DB_URL");
for (const value of [apiUrl, databaseUrl]) {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(value).hostname)) {
    throw new Error("Isolated E2E only accepts loopback Supabase endpoints.");
  }
}

const authSettings = await fetch(`${apiUrl}/auth/v1/settings`, { headers: { apikey: required("PUBLISHABLE_KEY") } }).then((response) => response.json());
const confirmationRequired = authSettings.mailer_autoconfirm === false;
if (process.env.CI === "true" && !confirmationRequired) throw new Error("CI email journeys require actual Auth email confirmation enabled.");
const mailUrl = confirmationRequired ? required("INBUCKET_URL", "MAILPIT_URL") : "";
if (mailUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(mailUrl).hostname)) throw new Error("Email tests only accept loopback Mailpit.");

const publicKey = required("PUBLISHABLE_KEY");
const secretKey = required("SECRET_KEY");
if (!publicKey.startsWith("sb_publishable_") || !secretKey.startsWith("sb_secret_")) {
  throw new Error("Modern-key E2E requires opaque publishable/secret keys issued by the local Supabase gateway.");
}
const keyProbe = await verifyKeyCutover({ apiUrl, projectRef: "local", mode: "before-revoke", synthetic: true,
  publishableKey: publicKey, secretKey, legacyAnonKey: required("ANON_KEY"), legacyServiceKey: required("SERVICE_ROLE_KEY") });
if (!keyProbe.verified) throw new Error(`Local cutover preflight failed: ${JSON.stringify(keyProbe.checks)}`);
console.log("Modern-key cutover preflight: catalog allowed, direct public cart denied, administrative cart allowed; legacy baseline still valid (not revoked).");
const runId = randomUUID().slice(0, 8);
const slug = `e2e-browser-${runId}`;
const otherSlug = `e2e-other-${runId}`;
const email = `owner-${runId}@example.test`;
const password = `Local-browser-${runId}-A9!`;
const supabase = createClient(apiUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
const { data, error } = await supabase.auth.admin.createUser({ email, password, email_confirm: true });
if (error || !data.user) throw new Error("Could not create the disposable browser test owner.");
const operatorEmail = `operator-${runId}@example.test`;
const operator = await supabase.auth.admin.createUser({ email: operatorEmail, password, email_confirm: true });
if (operator.error || !operator.data.user) throw new Error("Could not create the disposable browser test operator.");

const roleAccounts = {};
for (const key of ["ADMIN", "MANAGER", "SUPPORT", "OTHER_OWNER"]) {
  const roleEmail = key.toLowerCase() + "-" + runId + "@example.test";
  const createdRole = await supabase.auth.admin.createUser({ email: roleEmail, password, email_confirm: true });
  if (createdRole.error || !createdRole.data.user) throw new Error("Could not create isolated role fixture.");
  roleAccounts[key] = { id: createdRole.data.user.id, email: roleEmail };
}

const E2E_SQL_DRAFTS = ["docs/drafts/platform-settings.sql", "docs/drafts/bulk-import.sql", "docs/drafts/mfa.sql", "docs/drafts/logo-color.sql", "docs/drafts/catalog-feed.sql", "docs/drafts/price-calculator.sql", "docs/drafts/abandoned-carts.sql", "docs/drafts/own-delivery-zones.sql", "docs/drafts/own-delivery-scheduling.sql", "docs/drafts/own-delivery-distance.sql", "docs/drafts/own-delivery-route.sql"];
const database = new pg.Client({ connectionString: databaseUrl });
await database.connect();
try {
  await database.query("begin");
  // Match withSuperuser() in the integration fixtures: audit triggers
  // require an explicit actor even on the direct setup connection.
  // The transaction ends before any real browser request is executed.
  await database.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
  // Rascunhos de SQL da janela que o e2e exercita (docs/drafts/README.md): idempotentes e aplicados AQUI, não dentro
  // de um spec (a guarda proíbe DDL em spec). Quando um rascunho virar migration, saia da lista.
  // Só quando o job pede (E2E_APPLY_SQL_DRAFTS=1, partes do supabase-http). A réplica de homologação NUNCA liga isto:
  // ela precisa ser "produção + as migrations da janela", sem tabela que a janela não leva.
  if (process.env.E2E_APPLY_SQL_DRAFTS === "1") for (const draft of E2E_SQL_DRAFTS) await database.query(readFileSync(new URL(`../../${draft}`, import.meta.url), "utf8"));
  for (const tenantSlug of [slug, otherSlug]) {
    const tenant = await database.query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
       values ($1, $2, $3, 'active', now(), 'whatsapp', '11999999999') returning id`,
      [tenantSlug === slug ? "Loja E2E" : "Outra loja E2E", tenantSlug, tenantSlug === slug ? data.user.id : roleAccounts.OTHER_OWNER.id],
    );
    const tenantId = tenant.rows[0].id;
    await database.query(
      "update public.tenants set segment = 'apparel', instagram_handle = 'loja_e2e', contact_email = $1 where id = $2",
      [email, tenantId],
    );
    // Only the first tenant belongs to the owner used by the panel test.
    if (tenantSlug === slug) {
      await database.query(
        "insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'",
        [tenantId, data.user.id],
      );
      await database.query(
        "insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OPERATOR'",
        [tenantId, operator.data.user.id],
      );
    }
    if (tenantSlug === slug) {
      for (const key of ["ADMIN", "MANAGER", "SUPPORT"]) {
        await database.query("insert into public.tenant_members(tenant_id,user_id,role_id) select $1,$2,id from public.roles where key=$3", [tenantId,roleAccounts[key].id,key]);
      }
    } else {
      await database.query("insert into public.tenant_members(tenant_id,user_id,role_id) select $1,$2,id from public.roles where key='OWNER'", [tenantId,roleAccounts.OTHER_OWNER.id]);
    }
    await database.query(
      "insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'",
      [tenantId],
    );
    for (const [name, productSlug, price] of [["Produto E2E principal", "principal", 100], ["Produto E2E adicional", "adicional", 35]]) {
      const product = await database.query(
        "insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, $4, 'active') returning id",
        [tenantId, name, productSlug, price],
      );
      await database.query(
        "insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, 100)",
        [tenantId, product.rows[0].id],
      );
    }
    const variableProduct = await database.query(
      "insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Produto E2E com variantes', 'variantes', 120, 'active') returning id",
      [tenantId],
    );
    const variableId = variableProduct.rows[0].id;
    const option = await database.query(
      "insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Cor', 0) returning id",
      [tenantId, variableId],
    );
    for (const [position, color, price, promotion, stock, active] of [[0, "Preto", 120, 90, 5, true], [1, "Branco", 130, null, 0, true], [2, "Azul", 140, null, 5, false]]) {
      const value = await database.query(
        "insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id",
        [tenantId, option.rows[0].id, color, position],
      );
      const variant = await database.query(
        "insert into public.product_variants (tenant_id, product_id, sku, price, promotional_price, option_value_ids, is_active) values ($1, $2, $3, $4, $5, array[$6]::uuid[], $7) returning id",
        [tenantId, variableId, `E2E-${color.toUpperCase()}`, price, promotion, value.rows[0].id, active],
      );
      await database.query(
        "insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, $4)",
        [tenantId, variableId, variant.rows[0].id, stock],
      );
    }
    const unavailable = await database.query(
      "insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Produto E2E sem estoque', 'sem-estoque', 60, 'active') returning id",
      [tenantId],
    );
    await database.query(
      "insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, 0)",
      [tenantId, unavailable.rows[0].id],
    );
    await database.query("update public.shipping_settings set enabled = false where tenant_id = $1", [tenantId]);
  }
  await database.query("commit");
} catch (cause) {
  await database.query("rollback");
  throw cause;
} finally {
  await database.end();
}

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:E2E_|SUPABASE_|NEXT_PUBLIC_SUPABASE_|MERCADO_PAGO_|ASAAS_|RESEND_|SENTRY_|NEXT_PUBLIC_SENTRY_|VERCEL_|MELHOR_ENVIO_|BACKUP_|AWS_|B2_|S3_|OAUTH_STATE_SECRET$|CRON_SECRET$|EMAIL_FROM$|DATABASE_URL$)/.test(name),
));
Object.assign(env, {
  NODE_ENV: "production",
  NEXT_PUBLIC_SUPABASE_URL: apiUrl,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publicKey,
  SUPABASE_SECRET_KEY: secretKey,
  NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:3100",
  NEXT_PUBLIC_STOREFRONT_DOMAIN_SUFFIX: "vexo.local",
  TRIAL_HASH_SECRET: "disposable-browser-test-only-hash-secret",
  E2E_ISOLATED_SUPABASE: "1",
  E2E_BROWSER_CHANNEL: process.env.E2E_BROWSER_CHANNEL === "chrome" ? "chrome" : "",
  E2E_STOREFRONT_SLUG: slug,
  E2E_OTHER_STOREFRONT_SLUG: otherSlug,
  E2E_OWNER_EMAIL: email,
  E2E_OWNER_PASSWORD: password,
  E2E_OPERATOR_EMAIL: operatorEmail,
  E2E_ROLE_EMAILS: JSON.stringify({ OWNER: email, OPERATOR: operatorEmail, ...Object.fromEntries(Object.entries(roleAccounts).map(([key, value]) => [key, value.email])) }),
  E2E_EMAIL_CONFIRMATION: confirmationRequired ? "1" : "0",
  E2E_MAIL_API_URL: mailUrl,
  DATABASE_URL: databaseUrl,
  // Resend trocado por um servidor em loopback (tests/e2e/resend-stub.mjs): liga o "Meus pedidos" sem e-mail real.
  RESEND_API_KEY: "re_disposable_browser_test_only",
  EMAIL_FROM: "Loja sintética <loja@example.test>",
  RESEND_BASE_URL: "http://127.0.0.1:3199",
  E2E_RESEND_STUB_URL: "http://127.0.0.1:3199",
  // DNS do lojista e API de domínios da Vercel trocados por um servidor em loopback (tests/e2e/domain-stub.mjs). Credencial sintética.
  E2E_DOMAIN_STUB_URL: "http://127.0.0.1:3198",
  E2E_DOMAIN_POLL_SCALE: "0.02",
  VERCEL_API_TOKEN: "vca_disposable_browser_test_only",
  VERCEL_PROJECT_ID: "prj_stub",
  VERCEL_TEAM_ID: "team_stub",
});

const resendStub = spawn(process.execPath, [fileURLToPath(new URL("./resend-stub.mjs", import.meta.url))], { env: { RESEND_STUB_PORT: "3199" }, stdio: "ignore" });
// Sem unref o stub mantém o processo vivo depois do último teste e o job nunca termina.
resendStub.unref();
process.on("exit", () => resendStub.kill());

const domainStub = spawn(process.execPath, [fileURLToPath(new URL("./domain-stub.mjs", import.meta.url))], { env: { DOMAIN_STUB_PORT: "3198" }, stdio: "ignore" });
domainStub.unref();
process.on("exit", () => domainStub.kill());

function run(relativePath, args) {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL(relativePath, import.meta.url)), ...args], {
    cwd: root, env, stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log("Disposable loopback Supabase seeded; modern opaque keys required, legacy key variables absent, external integration credentials excluded.");
run("../../node_modules/next/dist/bin/next", ["build"]);
// Argumentos extras vão para o Playwright (o CI passa --project=<perfil> em matriz).
run("../../node_modules/@playwright/test/cli.js", ["test", "--config=playwright.supabase.config.ts", ...process.argv.slice(2)]);
