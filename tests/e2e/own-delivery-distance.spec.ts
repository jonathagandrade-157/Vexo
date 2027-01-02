import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { quoteInterCity } from "../../features/shipping/distance-source";
import { hydrated, login, masterSetPlanFeature, query, unique, visual } from "./local-commerce";

/**
 * F-1d (opção A) — preço da entrega própria por DISTÂNCIA, só entre cidades. Supabase local descartável, dados sintéticos, uma
 * loja nova por teste, cache de CEP semeado (a fonte de coordenadas — BrasilAPI v2, coordenada por cidade — NÃO é chamada aqui; o
 * contrato dela e a rede que falha estão nos testes unitários). Prova: o cliente de OUTRA cidade vê e paga o preço por distância
 * calculado pelo banco e o pedido grava cidade/UF e preço; dentro da cidade da loja, além do raio ou sem coordenada a entrega
 * própria não aparece (retirada segue) e, com zona por CEP, vale a zona; o lojista edita no painel (auditoria 'user', teto da
 * plataforma, texto de escopo) e o MASTER na ficha (motivo, auditoria 'master', «ajustado pela plataforma»); suporte só lê; tetos só
 * o MASTER grava; "master desliga → some"; axe AA; 360 px sem rolagem lateral. Depende de own-delivery-zones.sql e own-delivery-distance.sql.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const FEATURE_NAME = "Entrega própria por distância entre cidades";
const apiUrl = () => process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SCOPE = "O preço por km vale para outras cidades. Dentro da sua cidade, use zonas por bairro ou CEP.";

test.beforeEach(async () => {
  const applied = (await query("select count(*)::int as n from public.features where key = 'own_delivery_distance'")).rows[0].n as number;
  test.skip(applied === 0, "Rascunho supabase/migrations/20270102142000_own_delivery_distance.sql não aplicado.");
});

// Coordenadas medidas na fonte (ponto único por cidade).
const CAMPINAS = { city: "Campinas", state: "SP", point: { lat: -22.90556, lng: -47.06083 } };
const VALINHOS = { city: "Valinhos", state: "SP", point: { lat: -22.97083, lng: -46.99583 } };
const CURITIBA = { city: "Curitiba", state: "PR", point: { lat: -25.42778, lng: -49.27306 } };
const ZIP = { store: "13010000", valinhos: "13270000", curitiba: "80010000", holambra: "13825000", campinasBairro: "13020000" };
const CONFIG = { baseKm: 5, basePrice: 10, perKmPrice: 2, maxRadiusKm: 40, routeFactor: 1.3, rounding: 100 as const, minPrice: null, maxPrice: null };

const brl = (cents: number) => new RegExp(`R\\$\\s*${String(Math.floor(cents / 100))},${String(cents % 100).padStart(2, "0")}`);
function expectedCents() {
  const q = quoteInterCity(CONFIG, CAMPINAS, VALINHOS);
  if (q.status !== "ok") throw new Error("a conta de referência precisa estar dentro do raio");
  return q.priceCents;
}

async function createAccount(prefix: string) {
  const email = `${prefix}-${unique()}@example.test`;
  const created = await fetch(`${apiUrl()}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: process.env.SUPABASE_SECRET_KEY!, authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY!}`, "content-type": "application/json" },
    body: JSON.stringify({ email, password: process.env.E2E_OWNER_PASSWORD, email_confirm: true }),
  });
  expect(created.ok, "criar a conta descartável").toBe(true);
  return { email, userId: ((await created.json()) as { id: string }).id };
}

async function seedCep(cep: string, place: { city: string; state: string; point: { lat: number; lng: number } | null }, neighborhood: string | null = null) {
  await query(
    `insert into public.cep_lookup_cache (cep, state, city, neighborhood, latitude, longitude, fetched_at) values ($1, $2, $3, $4, $5, $6, now())
     on conflict (cep) do update set state = excluded.state, city = excluded.city, neighborhood = excluded.neighborhood, latitude = excluded.latitude, longitude = excluded.longitude, fetched_at = now()`,
    [cep, place.state, place.city, neighborhood, place.point?.lat ?? null, place.point?.lng ?? null],
  );
}

/** Loja em Campinas com entrega própria (SEM zona), retirada, produto de R$ 120 e preço por distância ligado. */
async function createStore(options: { distance?: boolean; address?: boolean; zone?: boolean } = {}) {
  const owner = await createAccount("f1d-dono");
  const storeSlug = `f1d-${unique()}`;
  const tenant = (
    await query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone, address_zip, address_city, address_state)
       values ('Loja Exemplo Sintética', $1, $2, 'active', now(), 'whatsapp', '11999999999', $3, $4, $5) returning id`,
      [storeSlug, owner.userId, options.address === false ? null : ZIP.store, options.address === false ? null : "Campinas", options.address === false ? null : "SP"],
    )
  ).rows[0].id as string;
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenant, owner.userId]);
  await query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenant]);
  await query("insert into public.shipping_settings (tenant_id, enabled) values ($1, true)", [tenant]);
  await query("insert into public.shipping_methods (tenant_id, type, name, price, estimated_days, status, sort_order) values ($1, 'own_delivery', 'Motoboy', 5, 3, 'active', 0)", [tenant]);
  await query("insert into public.shipping_methods (tenant_id, type, name, price, estimated_days, status, sort_order) values ($1, 'pickup', 'Retirar na loja', 0, null, 'active', 1)", [tenant]);
  if (options.zone) {
    await query(
      `insert into public.own_delivery_zones (tenant_id, name, price, estimated_days, min_order, free_above, zip_ranges, neighborhoods, active, sort_order)
       values ($1, 'Cambuí', 7, 1, null, null, '[{"from":13020000,"to":13029999}]'::jsonb, '{}', true, 0)`,
      [tenant],
    );
  }
  if (options.distance !== false) {
    await query(
      `insert into public.own_delivery_distance (tenant_id, enabled, base_km, base_price, per_km_price, max_radius_km, route_factor, rounding, estimated_days)
       values ($1, true, 5, 10, 2, 40, 1.3, 100, 2)`,
      [tenant],
    );
  }
  await seedCep(ZIP.store, CAMPINAS, "Centro");
  await seedCep(ZIP.valinhos, VALINHOS);
  await seedCep(ZIP.curitiba, CURITIBA);
  await seedCep(ZIP.holambra, { city: "Holambra", state: "SP", point: null });
  await seedCep(ZIP.campinasBairro, CAMPINAS, "Cambuí");
  const productSlug = `f1d-${unique()}`;
  const product = (await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Produto sintético', $2, 120, 'active') returning id", [tenant, productSlug])).rows[0].id as string;
  await query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, 50)", [tenant, product]);
  return { tenant, owner, slug: storeSlug, productSlug };
}

async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

async function addToCart(page: Page, storeSlug: string, productSlug: string) {
  await page.goto(`/loja/${storeSlug}/produto/${productSlug}`);
  const add = page.getByRole("main").getByRole("button", { name: /adicionar ao carrinho/i });
  await hydrated(add);
  await add.click();
  await expect(page.getByRole("main").getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
}

/** Abre o checkout com o carrinho cheio, preenche o cliente e digita o CEP. */
async function openCheckout(page: Page, store: { slug: string; productSlug: string }, zip: string) {
  await addToCart(page, store.slug, store.productSlug);
  await page.route("**/api/address/cep?*", (route) => route.fulfill({ json: { status: "not_found" } }));
  await page.goto(`/loja/${store.slug}/checkout`);
  await hydrated(page.getByLabel("Endereço", { exact: true }));
  await page.getByLabel("Nome completo", { exact: true }).fill("Cliente sintético");
  await page.getByLabel("E-mail", { exact: true }).fill(`buyer-${unique()}@example.test`);
  await page.getByLabel("Telefone / WhatsApp", { exact: true }).fill("11999999999");
  await page.getByLabel("CEP", { exact: true }).fill(zip);
}

async function fillAddress(page: Page, city: string, state: string) {
  await page.getByLabel("Endereço", { exact: true }).fill("Rua Sintética");
  await page.getByLabel("Número", { exact: true }).fill("10");
  await page.getByLabel("Bairro", { exact: true }).fill("Centro");
  await page.getByLabel("Cidade", { exact: true }).fill(city);
  await page.getByLabel("Estado", { exact: true }).selectOption(state);
  await page.locator('input[name="paymentPreference"][value="cash"]').check();
}

const motoboy = (page: Page) => page.getByRole("main").getByRole("radio", { name: /Motoboy/ });
const motoboyOption = (page: Page) => page.getByRole("main").locator("label").filter({ hasText: "Motoboy" });

test.describe("preço por distância entre cidades", () => {
  test("cliente de outra cidade vê e paga o preço por distância; o pedido grava a cidade e o valor do banco", async ({ page }, info) => {
    const store = await createStore();
    const cents = expectedCents();
    await openCheckout(page, store, ZIP.valinhos);
    await expect(motoboy(page)).toBeVisible();
    await expect(page.getByRole("main").getByRole("radio", { name: /Retirar na loja/ })).toBeVisible();
    await expect(motoboyOption(page)).toContainText("Valinhos/SP");
    await expect(motoboyOption(page)).toContainText(brl(cents));
    await motoboy(page).check();
    await fillAddress(page, "Valinhos", "SP");
    await visual(page, info, "checkout-distancia");
    await noSideScroll(page);
    await page.getByRole("main").getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
    await expect(page.getByRole("main").getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();

    const order = (await query("select id, shipping_total, shipping_zone_id, shipping_zone_name, shipping_estimated_days, total from public.orders where tenant_id = $1", [store.tenant])).rows;
    expect(order).toHaveLength(1);
    expect(Math.round(Number(order[0].shipping_total) * 100)).toBe(cents);
    expect(order[0].shipping_zone_id).toBeNull();
    expect(order[0].shipping_zone_name).toBe("Valinhos/SP");
    expect(order[0].shipping_estimated_days).toBe(2);
    expect(Math.round(Number(order[0].total) * 100)).toBe(12000 + cents);
    await expect(page.getByRole("main").getByTestId("order-shipping-modality")).toHaveText("Motoboy · Valinhos/SP");
    await noSideScroll(page);

    await login(page, store.owner.email);
    await page.goto(`/painel/pedidos/${order[0].id}`);
    await expect(page.getByRole("main")).toContainText("Valinhos/SP");
  });

  test("mesma cidade, além do raio e cidade sem coordenada: a entrega própria não aparece (retirada segue); com zona por CEP vale a zona", async ({ page }, info) => {
    const store = await createStore({ zone: true });
    await openCheckout(page, store, ZIP.curitiba);
    await expect(page.getByRole("main").getByRole("radio", { name: /Retirar na loja/ })).toBeVisible();
    await expect(motoboy(page)).toHaveCount(0);
    await expect(page.getByRole("main")).toContainText("Entrega própria não atende este CEP");

    await page.getByLabel("CEP", { exact: true }).fill(ZIP.holambra);
    await expect(page.getByRole("main")).toContainText("Entrega própria não atende este CEP");
    await expect(motoboy(page)).toHaveCount(0);
    await visual(page, info, "checkout-sem-entrega-propria");
    await noSideScroll(page);

    // Dentro da cidade da loja: a zona por CEP (R$ 7,00), nunca o preço por km.
    await page.getByLabel("CEP", { exact: true }).fill(ZIP.campinasBairro);
    await expect(motoboy(page)).toBeVisible();
    await expect(motoboyOption(page)).toContainText("Cambuí");
    await expect(motoboyOption(page)).toContainText(brl(700));

    // Sem a zona, o mesmo CEP da própria cidade não tem entrega própria (não existe preço por km dentro da cidade).
    await query("update public.own_delivery_zones set active = false where tenant_id = $1", [store.tenant]);
    await page.getByLabel("CEP", { exact: true }).fill(ZIP.valinhos);
    await expect(motoboy(page)).toBeVisible();
    await page.getByLabel("CEP", { exact: true }).fill(ZIP.campinasBairro);
    await expect(motoboy(page)).toHaveCount(0);
    expect((await query("select count(*)::int as n from public.orders where tenant_id = $1", [store.tenant])).rows[0].n).toBe(0);
  });

  test("lojista edita no painel: texto de escopo, erros por campo, teto da plataforma e auditoria 'user'; loja sem endereço é avisada", async ({ page }, info) => {
    const store = await createStore({ distance: false });
    await login(page, store.owner.email);
    await page.goto("/painel/configuracoes/entrega");
    const editor = page.getByRole("main").getByTestId("own-delivery-distance");
    await hydrated(editor.getByLabel(/Preço base/));
    await expect(editor.getByTestId("own-delivery-distance-scope")).toHaveText(SCOPE);
    await editor.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await visual(page, info, "painel-distancia");
    await noSideScroll(page);
    const axe = await new AxeBuilder({ page }).include("[data-testid=own-delivery-distance]").withTags(TAGS).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);

    // Campos vazios/errados: cada erro aparece junto do campo e nada é gravado.
    await editor.getByTestId("own-delivery-distance-enabled").check();
    await editor.getByRole("button", { name: "Salvar preço por distância" }).click();
    await expect(editor.getByText("Informe o preço base em reais, com até 2 casas (ex.: 8,50).")).toBeVisible();
    expect((await query("select count(*)::int as n from public.own_delivery_distance where tenant_id = $1", [store.tenant])).rows[0].n).toBe(0);

    // Teto da plataforma (raio 50 km por padrão).
    await editor.getByLabel(/Preço base/).fill("10");
    await editor.getByLabel(/R\$ por km extra/).fill("2");
    await editor.getByLabel(/Raio máximo/).fill("80");
    await editor.getByRole("button", { name: "Salvar preço por distância" }).click();
    await expect(editor.getByText(/passa do limite da plataforma \(50 km\)/)).toBeVisible();

    // Salva de verdade: aceita vírgula, vale na vitrine e fica auditado com ator 'user', sem dado de cliente.
    await editor.getByLabel(/Raio máximo/).fill("40");
    await editor.getByLabel(/Fator de rota/).fill("1,3");
    await editor.getByLabel("Arredondar o frete para cima").selectOption("100");
    await editor.getByLabel(/Prazo em dias/).fill("2");
    await editor.getByRole("button", { name: "Salvar preço por distância" }).click();
    await expect(editor.getByTestId("own-delivery-distance-saved")).toContainText("Preço por distância salvo");
    const row = (await query("select enabled, base_price, per_km_price, max_radius_km, route_factor, rounding, estimated_days from public.own_delivery_distance where tenant_id = $1", [store.tenant])).rows[0];
    expect(row).toMatchObject({ enabled: true, rounding: 100, estimated_days: 2 });
    expect(Number(row.base_price)).toBe(10);
    expect(Number(row.max_radius_km)).toBe(40);
    const audit = (await query("select actor_type, reason, before, after from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_DISTANCE_UPDATED' order by created_at desc limit 1", [store.tenant])).rows[0];
    expect(audit.actor_type).toBe("user");
    expect(JSON.stringify(audit)).not.toContain("example.test");

    // O que o lojista configurou é o que o cliente paga.
    await openCheckout(page, store, ZIP.valinhos);
    await expect(motoboyOption(page)).toContainText(brl(expectedCents()));

    // Loja sem endereço cadastrado: o aviso aparece e o banco recusa ligar.
    const bare = await createStore({ distance: false, address: false });
    await page.context().clearCookies();
    await login(page, bare.owner.email);
    await page.goto("/painel/configuracoes/entrega");
    const bareEditor = page.getByRole("main").getByTestId("own-delivery-distance");
    await hydrated(bareEditor.getByLabel(/Preço base/));
    await expect(bareEditor.getByTestId("own-delivery-distance-no-address")).toBeVisible();
    await bareEditor.getByTestId("own-delivery-distance-enabled").check();
    await bareEditor.getByLabel(/Preço base/).fill("10");
    await bareEditor.getByLabel(/R\$ por km extra/).fill("2");
    await bareEditor.getByRole("button", { name: "Salvar preço por distância" }).click();
    await expect(bareEditor.getByRole("alert").filter({ hasText: "Cadastre o endereço da loja" }).last()).toBeVisible();
    expect((await query("select count(*)::int as n from public.own_delivery_distance where tenant_id = $1", [bare.tenant])).rows[0].n).toBe(0);
  });

  test("MASTER edita pela ficha (motivo obrigatório, auditoria 'master', lojista vê «ajustado pela plataforma»); suporte só lê; tetos só o MASTER grava", async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    const store = await createStore();
    const roles = JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>;
    const masterEmail = roles.MANAGER!;
    const supportEmail = roles.SUPPORT!;
    const masterId = (await query("select id from auth.users where email = $1", [masterEmail])).rows[0].id as string;
    const supportId = (await query("select id from auth.users where email = $1", [supportEmail])).rows[0].id as string;
    const masterContext = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const supportContext = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const masterPage = await masterContext.newPage();
    const supportPage = await supportContext.newPage();
    const limitsBefore = (await query("select max_radius_km, min_route_factor, max_route_factor, default_route_factor from public.own_delivery_distance_limits")).rows[0];
    try {
      await login(masterPage, masterEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [masterId]);
      await masterPage.goto(`/master/lojas/${store.tenant}`);
      const editor = masterPage.getByRole("main").getByTestId("store-own-delivery").getByTestId("master-own-delivery-distance");
      await hydrated(editor.getByLabel(/Preço base/));
      await expect(editor.getByTestId("master-own-delivery-distance-scope")).toHaveText(SCOPE);
      await editor.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await visual(masterPage, info, "master-ficha-distancia");
      await noSideScroll(masterPage);

      // Sem motivo o navegador barra (e o servidor também): nada muda.
      await editor.getByLabel(/Preço base/).fill("12");
      await editor.getByRole("button", { name: "Salvar preço por distância" }).click();
      expect(Number((await query("select base_price from public.own_delivery_distance where tenant_id = $1", [store.tenant])).rows[0].base_price)).toBe(10);

      await editor.getByLabel(/Motivo da alteração/).fill("Ajuste a pedido do lojista");
      await editor.getByRole("button", { name: "Salvar preço por distância" }).click();
      await expect(editor.getByTestId("master-own-delivery-distance-saved")).toContainText("Preço por distância salvo");
      expect(Number((await query("select base_price from public.own_delivery_distance where tenant_id = $1", [store.tenant])).rows[0].base_price)).toBe(12);
      const audit = (await query("select actor_type, actor_user_id, reason from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_DISTANCE_UPDATED' order by created_at desc limit 1", [store.tenant])).rows[0];
      expect(audit.actor_type).toBe("master");
      expect(audit.actor_user_id).toBe(masterId);
      expect(audit.reason).toBe("Ajuste a pedido do lojista");

      // O lojista vê que foi a plataforma.
      await login(page, store.owner.email);
      await page.goto("/painel/configuracoes/entrega");
      await expect(page.getByRole("main").getByTestId("own-delivery-distance-platform-note")).toContainText("Ajustado pela plataforma em");

      // Suporte: vê, mas sem salvar.
      await login(supportPage, supportEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT') on conflict (user_id) do update set role = 'SUPPORT_AGENT'", [supportId]);
      await supportPage.goto(`/master/lojas/${store.tenant}`);
      const supportEditor = supportPage.getByRole("main").getByTestId("master-own-delivery-distance");
      await expect(supportEditor.getByLabel(/Preço base/)).toBeDisabled();
      await expect(supportEditor.getByRole("button", { name: "Salvar preço por distância" })).toHaveCount(0);
      await supportPage.goto("/master/configuracoes");
      const supportLimits = supportPage.getByRole("main").getByTestId("platform-distance-limits");
      await expect(supportLimits.getByLabel(/Teto: raio máximo/)).toBeDisabled();
      await expect(supportLimits.getByRole("button", { name: "Salvar limites" })).toHaveCount(0);

      // Tetos da plataforma: o MASTER grava com motivo (auditoria sem loja) e o lojista passa a ser barrado pelo novo teto.
      await masterPage.goto("/master/configuracoes");
      const limits = masterPage.getByRole("main").getByTestId("platform-distance-limits");
      await hydrated(limits.getByLabel(/Teto: raio máximo/));
      await limits.scrollIntoViewIfNeeded();
      await visual(masterPage, info, "master-limites-distancia");
      await noSideScroll(masterPage);
      await limits.getByLabel(/Teto: raio máximo/).fill("20");
      await limits.getByLabel(/Motivo da alteração/).fill("Piloto só na região metropolitana");
      await limits.getByRole("button", { name: "Salvar limites" }).click();
      await expect(limits.getByTestId("platform-distance-limits-saved")).toContainText("Limites salvos");
      expect((await query("select max_radius_km from public.own_delivery_distance_limits")).rows[0].max_radius_km).toBe(20);
      const limitsAudit = (await query("select actor_type, tenant_id from public.audit_logs where action = 'OWN_DELIVERY_DISTANCE_LIMITS_UPDATED' order by created_at desc limit 1")).rows[0];
      expect(limitsAudit.actor_type).toBe("master");
      expect(limitsAudit.tenant_id).toBeNull();

      await page.goto("/painel/configuracoes/entrega");
      const ownerEditor = page.getByRole("main").getByTestId("own-delivery-distance");
      await hydrated(ownerEditor.getByLabel(/Raio máximo/));
      await ownerEditor.getByLabel(/Raio máximo/).fill("30");
      await ownerEditor.getByRole("button", { name: "Salvar preço por distância" }).click();
      await expect(ownerEditor.getByText(/passa do limite da plataforma \(20 km\)/)).toBeVisible();

      // Valor inválido nos tetos (mínimo acima do padrão) é recusado.
      await masterPage.goto("/master/configuracoes");
      await hydrated(limits.getByLabel(/Teto: raio máximo/));
      await limits.getByLabel(/Teto: fator de rota mínimo/).fill("2");
      await limits.getByLabel(/Motivo da alteração/).fill("Tentativa inválida");
      await limits.getByRole("button", { name: "Salvar limites" }).click();
      await expect(limits.getByRole("alert")).toContainText(/fora do permitido/i);
    } finally {
      await query("update public.own_delivery_distance_limits set max_radius_km = $1, min_route_factor = $2, max_route_factor = $3, default_route_factor = $4", [
        limitsBefore.max_radius_km, limitsBefore.min_route_factor, limitsBefore.max_route_factor, limitsBefore.default_route_factor,
      ]);
      await query("delete from public.platform_admins where user_id = any($1::uuid[])", [[masterId, supportId]]);
      await masterContext.close();
      await supportContext.close();
    }
  });

  test("master desliga → some (entrega por distância, editor e ficha fora do plano); liga de novo → volta", async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    const store = await createStore();
    const planId = (await query("select plan_id from public.subscriptions where tenant_id = $1", [store.tenant])).rows[0].plan_id as string;
    const masterEmail = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const masterId = (await query("select id from auth.users where email = $1", [masterEmail])).rows[0].id as string;
    const context = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const masterPage = await context.newPage();
    try {
      await login(masterPage, masterEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [masterId]);
      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, false);

      await openCheckout(page, store, ZIP.valinhos);
      await expect(page.getByRole("main").getByRole("radio", { name: /Retirar na loja/ })).toBeVisible();
      await expect(motoboy(page)).toHaveCount(0);

      await login(page, store.owner.email);
      await page.goto("/painel/configuracoes/entrega");
      await expect(page.getByRole("main").getByTestId("own-delivery-distance")).toHaveCount(0);
      await masterPage.goto(`/master/lojas/${store.tenant}`);
      await expect(masterPage.getByRole("main").getByTestId("master-own-delivery-distance-off")).toContainText("Preço por distância fora do plano");
      await visual(masterPage, info, "master-distancia-fora-do-plano");

      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, true);
      await page.goto("/painel/configuracoes/entrega");
      await expect(page.getByRole("main").getByTestId("own-delivery-distance")).toBeVisible();
      await openCheckout(page, store, ZIP.valinhos);
      await expect(motoboy(page)).toBeVisible();
    } finally {
      await query("delete from public.platform_admins where user_id = $1", [masterId]);
      await context.close();
    }
  });
});
