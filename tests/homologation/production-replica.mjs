#!/usr/bin/env node
/**
 * Homologação de rollout em réplica isolada da produção.
 *
 * O workflow sobe um Supabase descartável (Auth, PostgREST, Storage,
 * Mailpit) contendo SOMENTE as migrations que a produção já tem
 * (scripts/operations/release-migrations.mjs: desde 02/01/2027 são as 167 da
 * 1ª janela; as pendentes são as da janela seguinte, se houver), executa:
 *
 *   seed          dados sintéticos realistas criados pelas APIs reais
 *                 (Auth admin, checkout_cart_secure via PostgREST)
 *   assert-before prova que a réplica está no estado ATUAL da produção:
 *                 a mesma sequência de versões dos arquivos já aplicados
 *                 (release-migrations.mjs, não um número fixo), as
 *                 correções que a produção já tem presentes (inclusive as
 *                 da 1ª janela: financeiro, mídia fechada) e nada da
 *                 janela seguinte ainda aplicado
 *   (migrations pendentes aplicadas na ordem, pelo CLI)
 *   assert-after  prova a sequência inteira de versões dos arquivos, que as
 *                 correções continuam, que a chave pública não lê campos
 *                 restritos nem pedidos, e que nenhum dado sintético
 *                 anterior foi alterado
 *
 * Recusa qualquer endpoint que não seja loopback e qualquer arquivo .env:
 * nunca toca produção, Preview ou serviços externos.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { migrationFiles, migrationVersions, PRODUCTION_APPLIED_COUNT, PRODUCTION_LAST_APPLIED, splitMigrations } from "../../scripts/operations/release-migrations.mjs";

/**
 * Um objeto que cada migration pendente cria, para a réplica provar "ainda não aplicada" antes e "aplicada" depois
 * sem depender só da contagem. A chave é o sufixo do arquivo (depois da versão de 14 dígitos); migration pendente que
 * não esteja aqui só é conferida pela sequência de versões.
 */
const PENDING_MARKERS = {
  k0_auth_lockout: "select to_regprocedure('public.auth_lockout_status(text[])') is not null",
  platform_settings: "select to_regclass('public.platform_settings') is not null",
  bulk_import: "select to_regclass('public.product_import_batches') is not null",
  mfa: "select to_regclass('public.mfa_recovery_codes') is not null",
  logo_color: "select exists (select 1 from public.features where key = 'logo_color_suggestion')",
  master_domains: "select to_regprocedure('public.master_domain_recheck_record(uuid,uuid,text)') is not null",
  platform_vault: "select to_regclass('public.platform_secrets') is not null",
  catalog_feed: "select exists (select 1 from public.features where key = 'catalog_feed')",
  price_calculator: "select exists (select 1 from public.features where key = 'price_calculator')",
  abandoned_carts: "select to_regclass('public.abandoned_carts') is not null",
  storefront_appearance: "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'tenants' and column_name = 'appearance_settings')",
  panel_accent: "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'tenants' and column_name = 'panel_accent')",
  own_delivery_zones: "select to_regclass('public.own_delivery_zones') is not null",
  own_delivery_scheduling: "select to_regclass('public.own_delivery_schedule') is not null",
  own_delivery_distance: "select to_regclass('public.own_delivery_distance') is not null",
};

/** Pendentes: na conferência "antes" elas estão fora da pasta (stage-production), então vêm de PENDING_MIGRATIONS_DIR. */
function pendingKeys() {
  const names = process.env.PENDING_MIGRATIONS_DIR ? migrationFiles(process.env.PENDING_MIGRATIONS_DIR) : splitMigrations().pending;
  return names.map((name) => name.slice(15, -4));
}

async function pendingMarkers() {
  const pending = pendingKeys();
  return withDb(async (db) => {
    const result = [];
    for (const key of pending) {
      const sql = PENDING_MARKERS[key];
      if (sql) result.push({ key, present: Object.values((await db.query(sql)).rows[0])[0] === true });
    }
    return result;
  });
}

const root = fileURLToPath(new URL("../../", import.meta.url));
for (const filename of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  if (existsSync(new URL(`../../${filename}`, import.meta.url))) throw new Error(`Refusing to run with ${filename} present.`);
}

const status = JSON.parse(execFileSync("supabase", ["status", "--output", "json"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
const pick = (...names) => {
  const value = names.map((name) => status[name]).find((candidate) => typeof candidate === "string" && candidate.length > 0);
  if (!value) throw new Error(`Local Supabase status is missing ${names.join(" or ")}.`);
  return value;
};
const apiUrl = pick("API_URL");
const databaseUrl = pick("DB_URL");
const publishableKey = pick("PUBLISHABLE_KEY");
const secretKey = pick("SECRET_KEY");
for (const url of [apiUrl, databaseUrl]) {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) throw new Error("Replica only accepts loopback endpoints.");
}
if (!publishableKey.startsWith("sb_publishable_") || !secretKey.startsWith("sb_secret_")) throw new Error("Replica requires the modern keys issued by the local gateway.");

const statePath = process.env.HOMOLOG_STATE ?? `${process.env.RUNNER_TEMP ?? "/tmp"}/vexo-homolog-state.json`;
const failures = [];
function check(label, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(label);
}

async function rest(path, { key, method = "GET", body } = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { apikey: key, "content-type": "application/json", accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: response.status, json };
}
const denied = (result) => [401, 403].includes(result.status);

async function withDb(fn) {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try { return await fn(db); } finally { await db.end(); }
}

async function privileges() {
  return withDb(async (db) => (await db.query(`select
      has_table_privilege('service_role', 'public.products', 'SELECT') as svc_products,
      has_function_privilege('anon', 'public.get_order_confirmation(uuid,uuid)', 'EXECUTE') as anon_confirmation,
      has_function_privilege('service_role', 'public.get_order_confirmation(uuid,uuid)', 'EXECUTE') as svc_confirmation,
      has_column_privilege('anon', 'public.tenants', 'pix_key', 'SELECT') as anon_pix,
      has_column_privilege('anon', 'public.tenants', 'created_by', 'SELECT') as anon_created_by,
      has_column_privilege('anon', 'public.tenant_domains', 'verification_token_hash', 'SELECT') as anon_domain_hash,
      has_table_privilege('anon', 'public.product_inventory', 'UPDATE') as anon_inventory_update,
      has_table_privilege('service_role', 'public.roles', 'SELECT') as svc_roles,
      has_table_privilege('service_role', 'public.tenant_members', 'INSERT') as svc_member_insert,
      has_column_privilege('authenticated', 'public.tenant_members', 'role_id', 'UPDATE') as auth_role_update,
      has_column_privilege('authenticated', 'public.tenant_members', 'status', 'UPDATE') as auth_status_update,
      has_table_privilege('authenticated', 'public.tenant_members', 'DELETE') as auth_member_delete,
      to_regclass('public.finance_titles') is not null as has_release_finance,
      (select coalesce(array_agg(version::text order by version), '{}') from supabase_migrations.schema_migrations) as versions,
      (select count(*)::int from pg_policies where schemaname = 'storage' and tablename = 'objects'
         and cmd = 'SELECT' and 'anon' = any(roles)) as anon_storage_select_policies,
      (select max(version) from supabase_migrations.schema_migrations) as last_migration,
      (select count(*)::int from supabase_migrations.schema_migrations) as migration_count`)).rows[0]);
}

async function fingerprint(state) {
  return withDb(async (db) => {
    const rows = await db.query(
      `select
         (select count(*)::int from public.orders where tenant_id = $1) as orders,
         (select count(*)::int from public.order_items oi join public.orders o on o.id = oi.order_id where o.tenant_id = $1) as order_items,
         (select coalesce(sum(stock_quantity), 0)::int from public.product_inventory where tenant_id = $1) as stock,
         (select count(*)::int from public.tenant_members where tenant_id = $1) as members,
         (select md5(coalesce(pix_key, '') || '|' || coalesce(address_street, '') || '|' || coalesce(created_by::text, '')) from public.tenants where id = $1) as tenant_digest,
         (select md5(string_agg(o.id::text || o.total::text || o.status || o.customer_name, ',' order by o.id)) from public.orders o where o.tenant_id = $1) as orders_digest`,
      [state.tenantId],
    );
    return rows.rows[0];
  });
}

async function seed() {
  const runId = randomUUID().slice(0, 8);
  const email = `homolog-owner-${runId}@example.test`;
  const password = `Homolog-${runId}-${randomBytes(6).toString("hex")}-A9!`;
  const admin = await fetch(`${apiUrl}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: secretKey, authorization: `Bearer ${secretKey}`, "content-type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const owner = await admin.json();
  if (!admin.ok || !owner?.id) throw new Error(`Synthetic owner creation failed (HTTP ${admin.status}).`);

  const state = await withDb(async (db) => {
    await db.query("begin");
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
    const tenant = await db.query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone,
                                   pix_enabled, pix_key, pix_key_type, pix_recipient_name,
                                   address_zip, address_street, address_number, address_neighborhood, address_city, address_state)
       values ('Loja Homologação', $1, $2, 'active', now(), 'whatsapp', '11999999999',
               true, 'homolog-pix@example.test', 'email', 'Titular Sintetico',
               '01310100', 'Rua Sintetica', '100', 'Centro', 'São Paulo', 'SP') returning id`,
      [`homolog-${runId}`, owner.id],
    );
    const tenantId = tenant.rows[0].id;
    await db.query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenantId, owner.id]);
    await db.query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenantId]);
    await db.query("update public.shipping_settings set enabled = false where tenant_id = $1", [tenantId]);
    const product = await db.query("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Produto Homologação', 'produto-homologacao', 80, 'active') returning id", [tenantId]);
    const productId = product.rows[0].id;
    await db.query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, 10)", [tenantId, productId]);
    await db.query(
      "insert into public.tenant_domains (tenant_id, domain, domain_type, status, verification_token_hash) values ($1, $2, 'custom', 'active', $3)",
      [tenantId, `homolog-${runId}.example.test`, createHash("sha256").update(runId).digest("hex")],
    );
    const ownerHash = createHash("sha256").update(randomBytes(32)).digest("hex");
    const cartId = randomUUID();
    await db.query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, tenantId, ownerHash]);
    await db.query("insert into public.cart_items (cart_id, tenant_id, product_id, quantity) values ($1, $2, $3, 2)", [cartId, tenantId, productId]);
    const openCartId = randomUUID();
    await db.query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [openCartId, tenantId, createHash("sha256").update(randomBytes(32)).digest("hex")]);
    await db.query("insert into public.cart_items (cart_id, tenant_id, product_id, quantity) values ($1, $2, $3, 1)", [openCartId, tenantId, productId]);
    await db.query("commit");
    return { runId, tenantId, productId, cartId, openCartId, ownerHash, ownerId: owner.id };
  });

  // Pedido criado pelo caminho real do BFF: RPC transacional via PostgREST.
  const checkout = await rest("/rest/v1/rpc/checkout_cart_secure", {
    key: secretKey,
    method: "POST",
    body: {
      p_tenant_id: state.tenantId, p_cart_id: state.cartId, p_owner_token_hash: state.ownerHash,
      p_customer_name: "Comprador Sintetico", p_customer_email: `buyer-${state.runId}@example.test`, p_customer_phone: "+5511999999999",
      p_shipping_address: { zip: "01310100", street: "Rua Sintetica", number: "1", complement: null, neighborhood: "Centro", city: "São Paulo", state: "SP" },
      p_order_source: "whatsapp", p_payment_channel: "external", p_requested_payment_method: "pix", p_cash_change_for: null,
      p_shipping_kind: "none", p_shipping_method_id: null, p_expected_shipping_price: null,
      p_me_service_id: null, p_me_service_name: null, p_me_price: null, p_me_estimated_days: null,
    },
  });
  const row = Array.isArray(checkout.json) ? checkout.json[0] : checkout.json;
  const result = row && typeof row === "object" && "result" in row ? row.result : row;
  if (checkout.status !== 200 || !result?.orderId) throw new Error(`Synthetic checkout failed (HTTP ${checkout.status}).`);
  state.orderId = result.orderId;
  state.before = await fingerprint(state);
  writeFileSync(statePath, JSON.stringify(state));
  console.log(`Synthetic tenant, owner, product, open cart and one order created (run ${state.runId}).`);
}

function loadState() {
  return JSON.parse(readFileSync(statePath, "utf8"));
}

const confirmationBody = (state) => ({ p_tenant_id: state.tenantId, p_order_id: state.orderId });
const cartEmbed = (state) => `/rest/v1/cart_items?select=quantity,products(name)&cart_id=eq.${state.openCartId}`;

/** Compara a sequência inteira de versões, não só a contagem; aponta a primeira divergência. */
function checkSequence(label, actual, expected) {
  const first = expected.findIndex((version, index) => actual[index] !== version);
  const divergence = first >= 0 ? first : actual.length !== expected.length ? expected.length : -1;
  check(label, divergence === -1, divergence === -1 ? `${actual.length} versões, última ${actual.at(-1)}` : `posição ${divergence + 1}: esperado ${expected[divergence] ?? "(fim)"}, encontrado ${actual[divergence] ?? "(fim)"}; ${actual.length} aplicadas, ${expected.length} esperadas`);
}

async function assertBefore() {
  const state = loadState();
  const p = await privileges();
  console.log(`Replica migration state: ${p.migration_count} applied, last ${p.last_migration}.`);
  const expected = migrationVersions(splitMigrations().applied);
  check("linha de base da produção conferida nos arquivos", expected.length === PRODUCTION_APPLIED_COUNT && expected.at(-1) === PRODUCTION_LAST_APPLIED);
  checkSequence("réplica parte da sequência exata da produção", p.versions, expected);
  // A 1ª janela já está em produção: o financeiro existe e a chave pública já não lista a mídia das lojas.
  check("1ª janela já na réplica (financeiro presente)", p.has_release_finance === true);
  check("1ª janela já na réplica (mídia: chave pública não lista storage.objects)", p.anon_storage_select_policies === 0, `${p.anon_storage_select_policies} policies`);
  for (const marker of await pendingMarkers()) check(`janela seguinte ainda não aplicada: ${marker.key}`, marker.present === false);
  // A produção tem as correções de 27/10, 07/11 e da 1ª janela (carrinho, confirmação, colunas da chave pública, equipe).
  await assertProductionFixes(state, p, "antes");
}

async function assertAfter() {
  const state = loadState();
  const p = await privileges();
  console.log(`Replica migration state: ${p.migration_count} applied, last ${p.last_migration}.`);
  checkSequence("produção + migrations pendentes aplicadas, na ordem dos arquivos", p.versions, migrationVersions());
  check("1ª janela continua presente (financeiro)", p.has_release_finance === true);
  for (const marker of await pendingMarkers()) check(`janela seguinte aplicada: ${marker.key}`, marker.present === true);
  check("mídia: chave pública não lista storage.objects", p.anon_storage_select_policies === 0, `${p.anon_storage_select_policies} policies`);
  await assertProductionFixes(state, p, "depois");

  const after = await fingerprint(state);
  check("dados sintéticos anteriores intactos", JSON.stringify(after) === JSON.stringify(state.before), JSON.stringify({ before: state.before, after }));
}

/** Correções que a produção já tem e que o release precisa manter. */
async function assertProductionFixes(state, p, phase) {
  const label = (text) => `${phase}: ${text}`;
  check(label("carrinho: servidor lê products"), p.svc_products === true);
  const cart = await rest(cartEmbed(state), { key: secretKey });
  check(label("carrinho: leitura do carrinho aberto com produto"), cart.status === 200 && cart.json?.[0]?.products?.name === "Produto Homologação", `HTTP ${cart.status}`);

  check(label("confirmação: RPC fora do alcance de anon"), p.anon_confirmation === false && p.svc_confirmation === true);
  const publicRpc = await rest("/rest/v1/rpc/get_order_confirmation", { key: publishableKey, method: "POST", body: confirmationBody(state) });
  check(label("confirmação: chave pública negada"), denied(publicRpc), `HTTP ${publicRpc.status}`);
  const serverRpc = await rest("/rest/v1/rpc/get_order_confirmation", { key: secretKey, method: "POST", body: confirmationBody(state) });
  check(label("confirmação: servidor lê o pedido existente"), serverRpc.status === 200 && serverRpc.json?.customerName === "Comprador Sintetico", `HTTP ${serverRpc.status}`);

  for (const column of ["pix_key", "pix_recipient_name", "address_street", "created_by"]) {
    const result = await rest(`/rest/v1/tenants?select=${column}&id=eq.${state.tenantId}`, { key: publishableKey });
    check(label(`dados: chave pública negada em tenants.${column}`), denied(result), `HTTP ${result.status}`);
  }
  const hash = await rest(`/rest/v1/tenant_domains?select=verification_token_hash&tenant_id=eq.${state.tenantId}`, { key: publishableKey });
  check(label("dados: chave pública negada no hash de verificação de domínio"), denied(hash), `HTTP ${hash.status}`);
  for (const table of ["orders", "order_items", "customers", "carts", "cart_items", "payments"]) {
    const result = await rest(`/rest/v1/${table}?select=*&limit=1`, { key: publishableKey });
    check(label(`dados: chave pública negada em ${table}`), denied(result), `HTTP ${result.status}`);
  }
  const storefront = await rest(`/rest/v1/tenants?select=id,name,slug,checkout_mode&id=eq.${state.tenantId}`, { key: publishableKey });
  check(label("vitrine: chave pública ainda lê os campos da vitrine"), storefront.status === 200 && storefront.json?.[0]?.name === "Loja Homologação", `HTTP ${storefront.status}`);
  const write = await rest(`/rest/v1/product_inventory?product_id=eq.${state.productId}`, { key: publishableKey, method: "PATCH", body: { stock_quantity: 999 } });
  check(label("dados: chave pública não altera estoque"), denied(write), `HTTP ${write.status}`);
  check(label("dados: sem DML anônimo no estoque"), p.anon_inventory_update === false);

  check(label("equipe: convite com privilégio mínimo"), p.svc_roles === true && p.svc_member_insert === true);
  check(label("equipe: sessão altera só role_id e pode remover"), p.auth_role_update === true && p.auth_status_update === false && p.auth_member_delete === true);

}

const command = process.argv[2];
if (command === "seed") await seed();
else if (command === "assert-before") await assertBefore();
else if (command === "assert-after") await assertAfter();
else throw new Error(`Unknown command: ${command}`);

if (failures.length) {
  console.error(`${failures.length} check(s) failed: ${failures.join("; ")}`);
  process.exit(1);
}
