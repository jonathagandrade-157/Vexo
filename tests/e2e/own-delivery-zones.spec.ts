import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { hydrated, login, masterSetPlanFeature, query, unique, visual } from "./local-commerce";

/**
 * F-1a — entrega própria por região. Supabase local descartável, dados sintéticos, uma loja nova por teste.
 * Prova: o cliente digita o CEP na página do produto, no carrinho e no checkout e vê as opções lado a lado (entrega própria com
 * zona, prazo e frete grátis; retirada); fora da área a entrega própria não aparece (só a linha neutra) e o servidor recusa se o
 * formulário for adulterado; o pedido grava e mostra modalidade, zona e preço; o lojista edita as zonas no painel e o MASTER na
 * ficha da loja (motivo obrigatório, auditoria com ator e antes/depois, «ajustado pela plataforma»); quem não é MASTER não
 * altera; "master desliga → some"; axe AA; 360 px sem rolagem lateral. O recurso vem de supabase/migrations/20270102140000_own_delivery_zones.sql.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const FEATURE_NAME = "Entrega própria por região";
const apiUrl = () => process.env.NEXT_PUBLIC_SUPABASE_URL!;
const reais = (text: string) => new RegExp(text.replace("R$ ", "R\\$\\s"));
const INSIDE = "01310-100";
const OUTSIDE = "99999-999";

test.beforeEach(async () => {
  const applied = (await query("select count(*)::int as n from public.features where key = 'own_delivery_zones'")).rows[0].n as number;
  test.skip(applied === 0, "Rascunho supabase/migrations/20270102140000_own_delivery_zones.sql não aplicado.");
});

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

/** Loja com frete ligado: entrega própria (preço antigo 5, que a zona substitui), retirada, uma zona Centro e um produto de R$ 120. */
async function createStore() {
  const owner = await createAccount("f1a-dono");
  const storeSlug = `f1a-${unique()}`;
  const tenant = (
    await query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
       values ('Loja Exemplo Sintética', $1, $2, 'active', now(), 'whatsapp', '11999999999') returning id`,
      [storeSlug, owner.userId],
    )
  ).rows[0].id as string;
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenant, owner.userId]);
  await query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenant]);
  await query("insert into public.shipping_settings (tenant_id, enabled) values ($1, true)", [tenant]);
  const own = (await query("insert into public.shipping_methods (tenant_id, type, name, price, estimated_days, status, sort_order) values ($1, 'own_delivery', 'Motoboy', 5, 3, 'active', 0) returning id", [tenant])).rows[0].id as string;
  await query("insert into public.shipping_methods (tenant_id, type, name, price, estimated_days, status, sort_order) values ($1, 'pickup', 'Retirar na loja', 0, null, 'active', 1)", [tenant]);
  await query(
    `insert into public.own_delivery_zones (tenant_id, name, price, estimated_days, min_order, free_above, zip_ranges, neighborhoods, active, sort_order)
     values ($1, 'Centro', 8.5, 1, null, 200, '[{"from":1000000,"to":1999999}]'::jsonb, '{}', true, 0)`,
    [tenant],
  );
  const productSlug = `f1a-${unique()}`;
  const product = (await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Produto sintético', $2, 120, 'active') returning id", [tenant, productSlug])).rows[0].id as string;
  await query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, 20)", [tenant, product]);
  return { tenant, owner, slug: storeSlug, productSlug, own };
}

async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

async function calculate(page: Page, zip: string) {
  const box = page.getByRole("main").getByTestId("shipping-calculator").getByLabel("CEP de entrega");
  await hydrated(box);
  await box.fill(zip);
  await expect(page.getByRole("main").getByTestId("shipping-calculator-result")).not.toContainText("Calculando");
}

async function addToCart(page: Page, storeSlug: string, productSlug: string) {
  await page.goto(`/loja/${storeSlug}/produto/${productSlug}`);
  const add = page.getByRole("main").getByRole("button", { name: /adicionar ao carrinho/i });
  await hydrated(add);
  await add.click();
  await expect(page.getByRole("main").getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
}

test.describe("entrega própria por região", () => {
  test("cliente dentro da área: calculadora (produto e carrinho), checkout e pedido com modalidade, zona e preço da zona", async ({ page }, info) => {
    const store = await createStore();
    await page.goto(`/loja/${store.slug}/produto/${store.productSlug}`);
    await calculate(page, INSIDE);
    const options = page.getByRole("main").getByTestId("shipping-calculator").getByTestId("shipping-calculator-option");
    await expect(options).toHaveCount(2);
    // Lado a lado, a mais barata primeiro: retirada (grátis) e depois o Motoboy com zona, prazo e quanto falta para o frete grátis.
    await expect(options.nth(0)).toContainText("Retirar na loja");
    await expect(options.nth(1)).toContainText("Motoboy");
    await expect(options.nth(1).getByTestId("shipping-option-detail")).toHaveText("amanhã · Centro");
    await expect(options.nth(1).getByTestId("shipping-option-price")).toHaveText(reais("R$ 8,50"));
    // Produto de R$ 120 + carrinho vazio: faltam R$ 80,00 para o frete grátis (200).
    await expect(options.nth(1).getByTestId("shipping-option-hint")).toHaveText(reais("Faltam R$ 80,00 para frete grátis"));
    await expect(page.getByRole("main").getByTestId("own-delivery-notice")).toHaveCount(0);
    // O bloco "Entrega e pagamento" não promete o preço fixo antigo (5,00): o preço da entrega própria depende do CEP.
    const purchaseInfo = page.getByRole("main").getByTestId("product-purchase-delivery");
    await expect(purchaseInfo).toContainText("Motoboy: preço e prazo pelo seu CEP");
    await expect(purchaseInfo).not.toContainText("5,00");
    await visual(page, info, "produto-dentro-da-area");
    await noSideScroll(page);

    const axe = await new AxeBuilder({ page }).include("[data-testid=shipping-calculator]").withTags(TAGS).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);

    // Carrinho: com 2 unidades (R$ 240) o frete passa a ser grátis.
    await addToCart(page, store.slug, store.productSlug);
    await page.goto(`/loja/${store.slug}/carrinho`);
    const cartPlus = page.getByRole("main").getByRole("button", { name: /aumentar|mais/i }).first();
    if (await cartPlus.count()) {
      await hydrated(cartPlus);
      await cartPlus.click();
      await expect(page.getByRole("main")).toContainText(reais("R$ 240,00"));
    }
    await calculate(page, INSIDE);
    await visual(page, info, "carrinho-calculadora");
    await noSideScroll(page);

    // Checkout: a opção aparece, escolhida por padrão a primeira; o pedido cobra o preço da zona (8,50), nunca os 5 antigos.
    await page.route("**/api/address/cep?*", (route) => route.fulfill({ json: { status: "not_found" } }));
    await page.goto(`/loja/${store.slug}/checkout`);
    await hydrated(page.getByLabel("Endereço", { exact: true }));
    await page.getByLabel("Nome completo", { exact: true }).fill("Cliente sintético");
    await page.getByLabel("E-mail", { exact: true }).fill(`buyer-${unique()}@example.test`);
    await page.getByLabel("Telefone / WhatsApp", { exact: true }).fill("11999999999");
    await page.getByLabel("CEP", { exact: true }).fill("01310100");
    const motoboy = page.getByRole("main").getByRole("radio", { name: /Motoboy/ });
    await expect(motoboy).toBeVisible();
    await motoboy.check();
    await page.getByLabel("Endereço", { exact: true }).fill("Rua Sintética");
    await page.getByLabel("Número", { exact: true }).fill("10");
    await page.getByLabel("Bairro", { exact: true }).fill("Centro");
    await page.getByLabel("Cidade", { exact: true }).fill("São Paulo");
    await page.getByLabel("Estado", { exact: true }).selectOption("SP");
    await page.locator('input[name="paymentPreference"][value="cash"]').check();
    await visual(page, info, "checkout-opcoes");
    await noSideScroll(page);
    await page.getByRole("main").getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
    await expect(page.getByRole("main").getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();

    const order = (await query("select shipping_total, shipping_method, shipping_zone_name, shipping_zone_id from public.orders where tenant_id = $1", [store.tenant])).rows;
    expect(order).toHaveLength(1);
    expect(Number(order[0].shipping_total)).toBe(0); // 2 unidades (R$ 240) passam de R$ 200: frete grátis da zona.
    expect(order[0].shipping_method).toBe("Motoboy");
    expect(order[0].shipping_zone_name).toBe("Centro");
    expect(order[0].shipping_zone_id).not.toBeNull();
    await expect(page.getByRole("main").getByTestId("order-shipping-modality")).toHaveText("Motoboy · Centro");
    await visual(page, info, "pedido-modalidade-zona");
    await noSideScroll(page);
  });

  test("abaixo do valor do frete grátis o pedido cobra o preço da zona (8,50), gravado com a zona", async ({ page }) => {
    const store = await createStore();
    await addToCart(page, store.slug, store.productSlug);
    await page.route("**/api/address/cep?*", (route) => route.fulfill({ json: { status: "not_found" } }));
    await page.goto(`/loja/${store.slug}/checkout`);
    await hydrated(page.getByLabel("Endereço", { exact: true }));
    await page.getByLabel("Nome completo", { exact: true }).fill("Cliente sintético");
    await page.getByLabel("E-mail", { exact: true }).fill(`buyer-${unique()}@example.test`);
    await page.getByLabel("Telefone / WhatsApp", { exact: true }).fill("11999999999");
    await page.getByLabel("CEP", { exact: true }).fill("01310100");
    const motoboy = page.getByRole("main").getByRole("radio", { name: /Motoboy/ });
    await expect(motoboy).toBeVisible();
    await expect(page.getByRole("main").getByTestId("shipping-option-detail")).toHaveText("amanhã · Centro");
    await expect(page.getByRole("main").getByTestId("shipping-option-hint")).toHaveText(reais("Faltam R$ 80,00 para frete grátis"));
    await motoboy.check();
    await page.getByLabel("Endereço", { exact: true }).fill("Rua Sintética");
    await page.getByLabel("Número", { exact: true }).fill("10");
    await page.getByLabel("Bairro", { exact: true }).fill("Centro");
    await page.getByLabel("Cidade", { exact: true }).fill("São Paulo");
    await page.getByLabel("Estado", { exact: true }).selectOption("SP");
    await page.locator('input[name="paymentPreference"][value="cash"]').check();
    await page.getByRole("main").getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
    await expect(page.getByRole("main").getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
    const order = (await query("select shipping_total, shipping_zone_name, total from public.orders where tenant_id = $1", [store.tenant])).rows[0];
    expect(Number(order.shipping_total)).toBe(8.5);
    expect(order.shipping_zone_name).toBe("Centro");
    expect(Number(order.total)).toBe(128.5);
    await expect(page.getByRole("main").getByTestId("order-shipping-modality")).toHaveText("Motoboy · Centro");
  });

  test("fora da área: só a linha neutra (sem botão, sem preço); formulário adulterado é recusado pelo servidor e nenhum pedido nasce", async ({ page }, info) => {
    const store = await createStore();
    await page.goto(`/loja/${store.slug}/produto/${store.productSlug}`);
    await calculate(page, OUTSIDE);
    const calc = page.getByRole("main").getByTestId("shipping-calculator");
    await expect(calc.getByTestId("own-delivery-notice")).toHaveText("Entrega própria não atende este CEP");
    await expect(calc.getByTestId("shipping-calculator-option")).toHaveCount(1); // só a retirada
    await expect(calc).not.toContainText("Motoboy");
    await expect(calc.getByTestId("own-delivery-notice").getByRole("button")).toHaveCount(0);
    await visual(page, info, "produto-fora-da-area");
    await noSideScroll(page);

    // Adultera a cotação do navegador: injeta a opção de entrega própria para um CEP fora da área.
    await addToCart(page, store.slug, store.productSlug);
    await page.route("**/api/shipping/quote?*", (route) =>
      route.fulfill({ json: { status: "ok", options: [{ id: store.own, name: "Motoboy", price: 8.5, estimatedDays: 1, type: "own_delivery", zoneName: "Centro", free: false, missingForFree: 80 }] } }),
    );
    await page.route("**/api/address/cep?*", (route) => route.fulfill({ json: { status: "not_found" } }));
    await page.goto(`/loja/${store.slug}/checkout`);
    await hydrated(page.getByLabel("Endereço", { exact: true }));
    await page.getByLabel("Nome completo", { exact: true }).fill("Cliente sintético");
    await page.getByLabel("E-mail", { exact: true }).fill(`buyer-${unique()}@example.test`);
    await page.getByLabel("Telefone / WhatsApp", { exact: true }).fill("11999999999");
    await page.getByLabel("CEP", { exact: true }).fill("99999999");
    await expect(page.getByRole("main").getByRole("radio", { name: /Motoboy/ })).toBeChecked();
    await page.getByLabel("Endereço", { exact: true }).fill("Rua Sintética");
    await page.getByLabel("Número", { exact: true }).fill("10");
    await page.getByLabel("Bairro", { exact: true }).fill("Centro");
    await page.getByLabel("Cidade", { exact: true }).fill("São Paulo");
    await page.getByLabel("Estado", { exact: true }).selectOption("SP");
    await page.locator('input[name="paymentPreference"][value="cash"]').check();
    await page.getByRole("main").getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
    await expect(page.getByRole("main").getByRole("alert").filter({ hasText: /frete mudou|não atende/i })).toBeVisible();
    expect((await query("select count(*)::int as n from public.orders where tenant_id = $1", [store.tenant])).rows[0].n).toBe(0);
  });

  test("lojista edita as zonas no painel: vale na vitrine, auditoria com ator 'user' e sem sobreposição", async ({ page }, info) => {
    const store = await createStore();
    await login(page, store.owner.email);
    await page.goto("/painel/configuracoes/entrega");
    const editor = page.getByRole("main").getByTestId("own-delivery-zones");
    await hydrated(editor.getByLabel("Nome da zona").first());
    await expect(editor.getByLabel("Nome da zona").first()).toHaveValue("Centro");
    await visual(page, info, "painel-zonas");
    await noSideScroll(page);
    const axe = await new AxeBuilder({ page }).include("[data-testid=own-delivery-zones]").withTags(TAGS).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);

    // Zona sobreposta: recusada com a explicação, nada gravado.
    await editor.getByTestId("own-delivery-zones-add").click();
    const second = editor.getByLabel("Nome da zona").nth(1);
    await second.fill("Sul");
    await editor.getByLabel("Preço do frete (R$)").nth(1).fill("12");
    await editor.getByLabel("Faixas de CEP (uma por linha)").nth(1).fill("01500-000 a 02500-000");
    await editor.getByRole("button", { name: "Salvar zonas" }).click();
    await expect(editor.getByTestId("own-delivery-zones-zone-issues")).toContainText("se sobrepõem");
    expect((await query("select count(*)::int as n from public.own_delivery_zones where tenant_id = $1", [store.tenant])).rows[0].n).toBe(1);

    // Corrige e salva: a vitrine passa a usar o novo preço.
    await editor.getByLabel("Faixas de CEP (uma por linha)").nth(1).fill("02000-000 a 02500-000");
    await editor.getByLabel("Preço do frete (R$)").first().fill("9,90");
    await editor.getByRole("button", { name: "Salvar zonas" }).click();
    await expect(editor.getByTestId("own-delivery-zones-saved")).toContainText("Zonas de entrega salvas");
    const zones = (await query("select name, price from public.own_delivery_zones where tenant_id = $1 order by sort_order", [store.tenant])).rows;
    expect(zones.map((z) => `${z.name}:${Number(z.price)}`)).toEqual(["Centro:9.9", "Sul:12"]);
    const audit = (await query("select actor_type, reason, before, after from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_ZONES_UPDATED' order by created_at desc limit 1", [store.tenant])).rows[0];
    expect(audit.actor_type).toBe("user");
    expect(JSON.stringify(audit.before)).toContain("Centro");
    await page.goto(`/loja/${store.slug}/produto/${store.productSlug}`);
    await calculate(page, INSIDE);
    await expect(page.getByRole("main").getByTestId("shipping-calculator-option").filter({ hasText: "Motoboy" }).getByTestId("shipping-option-price")).toHaveText(reais("R$ 9,90"));
  });

  test("entrega própria ativa e sem nenhuma zona: o painel pede a zona; com a zona cadastrada o aviso some", async ({ page }, info) => {
    const store = await createStore();
    await query("delete from public.own_delivery_zones where tenant_id = $1", [store.tenant]);
    await login(page, store.owner.email);
    await page.goto("/painel/configuracoes/entrega");
    const alert = page.getByRole("main").getByTestId("own-delivery-zones-alert");
    await expect(alert).toContainText("Cadastre uma zona para continuar oferecendo entrega própria");
    await expect(alert).toHaveAttribute("data-kind", "needs_zone");
    await visual(page, info, "painel-aviso-sem-zona");
    await noSideScroll(page);

    // O servidor de fato não oferece a modalidade sem zona (fail-closed): o aviso diz a verdade.
    await page.goto(`/loja/${store.slug}/produto/${store.productSlug}`);
    await calculate(page, INSIDE);
    await expect(page.getByRole("main").getByTestId("shipping-calculator-option").filter({ hasText: "Motoboy" })).toHaveCount(0);

    await page.goto("/painel/configuracoes/entrega");
    const editor = page.getByRole("main").getByTestId("own-delivery-zones");
    await hydrated(editor.getByTestId("own-delivery-zones-add"));
    await editor.getByTestId("own-delivery-zones-add").click();
    await editor.getByLabel("Nome da zona").first().fill("Centro");
    await editor.getByLabel("Preço do frete (R$)").first().fill("8,50");
    await editor.getByLabel("Faixas de CEP (uma por linha)").first().fill("01000-000 a 01999-999");
    await editor.getByRole("button", { name: "Salvar zonas" }).click();
    await expect(editor.getByTestId("own-delivery-zones-saved")).toContainText("Zonas de entrega salvas");
    await page.goto("/painel/configuracoes/entrega");
    await expect(page.getByRole("main").getByTestId("own-delivery-zones-alert")).toHaveCount(0);
  });

  test("MASTER edita pela ficha da loja (motivo obrigatório, auditoria 'master', lojista vê «ajustado pela plataforma»); suporte só lê; quem não é da plataforma sai", async ({ page, browser }, info) => {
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
    try {
      // Quem não é da plataforma não chega à ficha: volta ao painel, nada muda.
      await login(page, store.owner.email);
      await page.goto(`/master/lojas/${store.tenant}`);
      await expect(page).toHaveURL(/\/painel/);

      // Entra como lojista comum (o login leva ao painel) e só então vira MASTER, como nos outros specs do master.
      await login(masterPage, masterEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [masterId]);
      await masterPage.goto(`/master/lojas/${store.tenant}`);
      const section = masterPage.getByTestId("store-own-delivery");
      const editor = section.getByTestId("master-own-delivery-zones");
      await hydrated(editor.getByLabel("Nome da zona").first());
      await visual(masterPage, info, "master-ficha-entrega");
      await noSideScroll(masterPage);

      // Sem motivo: o navegador barra e, se chegar ao servidor, ele recusa.
      await editor.getByLabel("Preço do frete (R$)").first().fill("7,00");
      await editor.getByRole("button", { name: "Salvar zonas" }).click();
      expect((await query("select price from public.own_delivery_zones where tenant_id = $1", [store.tenant])).rows[0].price).toBe("8.50");

      await editor.getByLabel(/Motivo da alteração/).fill("Ajuste a pedido do lojista");
      await editor.getByRole("button", { name: "Salvar zonas" }).click();
      await expect(editor.getByTestId("master-own-delivery-zones-saved")).toContainText("Zonas de entrega salvas");
      expect(Number((await query("select price from public.own_delivery_zones where tenant_id = $1", [store.tenant])).rows[0].price)).toBe(7);
      const audit = (await query("select actor_type, actor_user_id, reason, before, after from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_ZONES_UPDATED' order by created_at desc limit 1", [store.tenant])).rows[0];
      expect(audit.actor_type).toBe("master");
      expect(audit.actor_user_id).toBe(masterId);
      expect(audit.reason).toBe("Ajuste a pedido do lojista");
      expect(JSON.stringify(audit.before)).toContain("8.5");
      expect(JSON.stringify(audit.after)).toContain("7");
      expect(JSON.stringify(audit)).not.toContain("example.test"); // nenhum dado pessoal

      // O lojista vê que foi a plataforma.
      await page.goto("/painel/configuracoes/entrega");
      await expect(page.getByRole("main").getByTestId("own-delivery-zones-platform-note")).toContainText("Ajustado pela plataforma em");

      // Suporte: vê a ficha, mas sem salvar.
      await login(supportPage, supportEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT') on conflict (user_id) do update set role = 'SUPPORT_AGENT'", [supportId]);
      await supportPage.goto(`/master/lojas/${store.tenant}`);
      const supportEditor = supportPage.getByTestId("master-own-delivery-zones");
      await expect(supportEditor.getByLabel("Nome da zona").first()).toBeDisabled();
      await expect(supportEditor.getByRole("button", { name: "Salvar zonas" })).toHaveCount(0);
    } finally {
      await query("delete from public.platform_admins where user_id = any($1::uuid[])", [[masterId, supportId]]);
      await masterContext.close();
      await supportContext.close();
    }
  });

  test("master desliga → some (vitrine sem entrega própria, editor some, ficha mostra fora do plano); liga de novo → volta", async ({ page, browser }, info) => {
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
      await page.goto(`/loja/${store.slug}/produto/${store.productSlug}`);
      await calculate(page, INSIDE);
      await expect(page.getByRole("main").getByTestId("shipping-calculator")).not.toContainText("Motoboy");
      await login(page, store.owner.email);
      await page.goto("/painel/configuracoes/entrega");
      await expect(page.getByRole("main").getByTestId("own-delivery-zones")).toHaveCount(0);
      await masterPage.goto(`/master/lojas/${store.tenant}`);
      await expect(masterPage.getByTestId("store-own-delivery")).toContainText("Fora do plano");
      await visual(masterPage, info, "master-entrega-fora-do-plano");

      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, true);
      await page.goto(`/loja/${store.slug}/produto/${store.productSlug}`);
      await calculate(page, INSIDE);
      await expect(page.getByRole("main").getByTestId("shipping-calculator")).toContainText("Motoboy");
      await page.goto("/painel/configuracoes/entrega");
      await expect(page.getByRole("main").getByTestId("own-delivery-zones")).toBeVisible();
    } finally {
      await query("delete from public.platform_admins where user_id = $1", [masterId]);
      await context.close();
    }
  });
});
