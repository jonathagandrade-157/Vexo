import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { hydrated, login, masterSetPlanFeature, otherSlug, query, resetCheckoutRateLimit, slug as sharedSlug, tenantId, unique, visual } from "./local-commerce";

/**
 * K5 — recuperação de carrinho abandonado. Supabase local descartável, dados sintéticos, uma loja nova por teste.
 * Prova: aceite começa desmarcado e só com ele (e contato válido) algo é gravado; desmarcar apaga; o pedido baixa a linha e
 * apaga o contato; a tela do painel (lista, indicadores, filtro de período, "Lembrar pelo WhatsApp" com mensagem editável e
 * link de retomada); o link de retomada (preço e estoque de hoje, adulterado, de outra loja, de outra finalidade, sem dado de
 * ninguém, carrinho que já virou pedido); a exclusão pedida pelo cliente; RLS com uma segunda loja e permissões; retenção de
 * 30 dias; axe AA; celular sem rolagem lateral; e "master desliga → some" pela matriz de planos.
 * O recurso `abandoned_cart_recovery` vem do rascunho docs/drafts/abandoned-carts.sql: sem ele estes casos ficam pulados.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const FEATURE_NAME = "Recuperação de carrinho abandonado";
const SCREEN = "/painel/carrinhos-abandonados";
const apiUrl = () => process.env.NEXT_PUBLIC_SUPABASE_URL!;
const reais = (text: string) => new RegExp(text.replace("R$ ", "R\\$\\s"));

test.beforeEach(async () => {
  const applied = (await query("select count(*)::int as n from public.features where key = 'abandoned_cart_recovery'")).rows[0].n as number;
  test.skip(applied === 0, "Rascunho docs/drafts/abandoned-carts.sql não aplicado.");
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

async function createStore(label: string) {
  const owner = await createAccount(`${label}-dono`);
  const storeSlug = `k5-${unique()}`;
  const tenant = (
    await query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
       values ('Loja Exemplo Sintética', $1, $2, 'active', now(), 'whatsapp', '11999999999') returning id`,
      [storeSlug, owner.userId],
    )
  ).rows[0].id as string;
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenant, owner.userId]);
  await query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenant]);
  return { tenant, owner, slug: storeSlug };
}

async function seedProduct(tenant: string, stock: number, price = 120) {
  const name = `Produto sintético ${unique()}`;
  const productSlug = `k5-${unique()}`;
  const id = (await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, $4, 'active') returning id", [tenant, name, productSlug, price])).rows[0].id as string;
  await query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, $3)", [tenant, id, stock]);
  return { id, name, slug: productSlug };
}

/** Registro direto (fora do checkout) para montar a tela do painel; a idade é em minutos desde a última atividade. */
async function seedAbandoned(tenant: string, over: { minutes: number; total: number; email?: string | null; phone?: string | null; items?: unknown[]; remindedMinutesAgo?: number }) {
  return (
    await query(
      `insert into public.abandoned_carts (tenant_id, cart_id, contact_email, contact_phone, consent_at, consent_version, total, items, updated_at, created_at, reminded_at)
       values ($1, gen_random_uuid(), $2, $3, now(), 'teste', $4, $5::jsonb, now() - make_interval(mins => $6), now() - make_interval(mins => $6 + 5),
               case when $7::int is null then null else now() - make_interval(mins => $7::int) end)
       returning id`,
      [tenant, over.email === undefined ? "ana@example.test" : over.email, over.phone === undefined ? "5511987654321" : over.phone, over.total, JSON.stringify(over.items ?? []), over.minutes, over.remindedMinutesAgo ?? null],
    )
  ).rows[0].id as string;
}

const rowsOf = async (tenant: string) => (await query("select * from public.abandoned_carts where tenant_id = $1 order by created_at", [tenant])).rows;

async function buyerAdds(page: Page, storeSlug: string, productSlug: string) {
  await page.goto(`/loja/${storeSlug}/produto/${productSlug}`);
  const add = page.getByRole("main").getByRole("button", { name: /adicionar ao carrinho/i });
  await hydrated(add);
  await add.click();
  await expect(page.getByRole("main").getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
}

async function openCheckout(page: Page, storeSlug: string) {
  await page.route("**/api/address/cep?*", (route) => route.fulfill({ json: { status: "not_found" } }));
  await page.goto(`/loja/${storeSlug}/checkout`);
  await hydrated(page.getByLabel("Endereço", { exact: true }));
}

const consentBox = (page: Page) => page.getByRole("main").getByRole("checkbox", { name: /lembrete do meu carrinho/i });

async function fillIdentity(page: Page, email: string, phone = "11999999999") {
  await page.getByLabel("Nome completo", { exact: true }).fill("Cliente sintético");
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Telefone / WhatsApp", { exact: true }).fill(phone);
}

async function finishWhatsappOrder(page: Page) {
  await page.getByLabel("CEP", { exact: true }).fill("01310100");
  await expect(page.getByRole("main").getByRole("button", { name: "Continuar no WhatsApp", exact: true })).toBeEnabled();
  await page.getByLabel("Endereço", { exact: true }).fill("Rua Sintética");
  await page.getByLabel("Número", { exact: true }).fill("10");
  await page.getByLabel("Bairro", { exact: true }).fill("Centro");
  await page.getByLabel("Cidade", { exact: true }).fill("São Paulo");
  await page.getByLabel("Estado", { exact: true }).selectOption("SP");
  await page.locator('input[name="paymentPreference"][value="cash"]').check();
  await page.getByRole("main").getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
  await expect(page.getByRole("main").getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
}

/** Abre a mensagem de lembrete do primeiro carrinho da lista e devolve o texto (com o link de retomada e o de exclusão). */
async function reminderMessage(page: Page, owner: { email: string }, rowIndex = 0) {
  await login(page, owner.email);
  await page.goto(SCREEN);
  const row = page.getByRole("main").getByTestId("abandoned-cart-row").nth(rowIndex);
  await hydrated(row.getByRole("button", { name: "Lembrar pelo WhatsApp" }));
  await row.getByRole("button", { name: "Lembrar pelo WhatsApp" }).click();
  const message = await row.getByRole("textbox").inputValue();
  const resume = /(https?:\/\/\S+\/retomar\?\S+)/.exec(message)?.[1];
  const forget = /(https?:\/\/\S+\/lembrete\?\S+)/.exec(message)?.[1];
  expect(resume, "link de retomada na mensagem").toBeTruthy();
  expect(forget, "link de exclusão na mensagem").toBeTruthy();
  return { message, resume: new URL(resume!), forget: new URL(forget!), row };
}

/**
 * R-1 — abrir o link só mostra a página com o botão; o carrinho é refeito no toque (POST). Esta é a ida completa de quem
 * recebeu a mensagem: abre o link e toca em "Retomar meu carrinho".
 */
async function resumeVia(page: Page, link: URL) {
  await page.goto(link.pathname + link.search);
  const confirm = page.getByRole("main").getByRole("button", { name: "Retomar meu carrinho" });
  await confirm.click();
}

async function customer(browser: Browser, baseURL: string) {
  const context = await browser.newContext({ baseURL });
  return { context, page: await context.newPage() };
}

test.describe("Carrinho abandonado", () => {
  test("o aceite começa desmarcado; só com ele e com contato válido algo é gravado; desmarcar apaga; o pedido baixa a linha e apaga o contato", async ({ page }, info) => {
    test.setTimeout(180_000);
    await resetCheckoutRateLimit();
    const store = await createStore("k5-aceite");
    const product = await seedProduct(store.tenant, 5, 120);
    await buyerAdds(page, store.slug, product.slug);
    await openCheckout(page, store.slug);

    const box = consentBox(page);
    await hydrated(box);
    await expect(box).not.toBeChecked();
    await expect(page.getByRole("main").getByTestId("abandoned-cart-consent")).toContainText("Posso pedir para apagar esses dados quando quiser");
    await fillIdentity(page, "Ana.K5@Example.test");
    await page.getByLabel("Telefone / WhatsApp", { exact: true }).blur();
    expect(await rowsOf(store.tenant), "sem aceite, nada é gravado").toHaveLength(0);

    // Marcado sem contato válido: avisa e não grava.
    await page.getByLabel("E-mail", { exact: true }).fill("");
    await page.getByLabel("Telefone / WhatsApp", { exact: true }).fill("");
    await box.check();
    await expect(page.getByRole("main").getByRole("status").filter({ hasText: "Preencha seu e-mail ou WhatsApp" })).toBeVisible();
    expect(await rowsOf(store.tenant)).toHaveLength(0);

    await fillIdentity(page, "Ana.K5@Example.test");
    await page.getByLabel("Telefone / WhatsApp", { exact: true }).blur();
    await expect.poll(async () => (await rowsOf(store.tenant)).length, { message: "o carrinho foi registrado com o aceite" }).toBe(1);
    await expect(page.getByRole("main").getByRole("status").filter({ hasText: "Guardamos seu carrinho" })).toBeVisible();
    const [stored] = await rowsOf(store.tenant);
    expect(stored).toMatchObject({ contact_email: "ana.k5@example.test", contact_phone: "5511999999999", consent_version: expect.any(String), step: "checkout", order_id: null });
    expect(Number(stored.total)).toBe(120);
    expect(stored.consent_at).toBeTruthy();
    expect(stored.items).toEqual([expect.objectContaining({ productId: product.id, quantity: 1, name: product.name })]);
    // O preço do item não é guardado como promessa: só o total do momento e os itens.
    expect(JSON.stringify(stored.items)).not.toMatch(/price|preco/i);
    await visual(page, info, "checkout-aceite-marcado");
    const axe = await new AxeBuilder({ page }).include('[data-testid="abandoned-cart-consent"]').withTags(TAGS).analyze();
    expect(axe.violations, JSON.stringify(axe.violations.map((v) => v.id))).toEqual([]);

    await box.uncheck();
    await expect(page.getByRole("main").getByRole("status").filter({ hasText: "Não guardamos nada" })).toBeVisible();
    await expect.poll(async () => (await rowsOf(store.tenant)).length, { message: "desmarcar apagou" }).toBe(0);

    await box.check();
    await expect.poll(async () => (await rowsOf(store.tenant)).length).toBe(1);
    await finishWhatsappOrder(page);
    await expect.poll(async () => (await rowsOf(store.tenant))[0]?.order_id, { message: "o pedido baixou a linha" }).not.toBeNull();
    const [done] = await rowsOf(store.tenant);
    expect(done).toMatchObject({ contact_email: null, contact_phone: null });
    expect(done.ordered_at).toBeTruthy();
  });

  test("painel: lista, indicadores e filtro de período; lembrar pelo WhatsApp com mensagem editável; recuperado entra na taxa", async ({ page, browser }, info) => {
    test.setTimeout(240_000);
    await resetCheckoutRateLimit();
    const store = await createStore("k5-painel");
    const product = await seedProduct(store.tenant, 10, 80);
    const item = { productId: product.id, variantId: null, name: product.name, variantLabel: null, quantity: 2 };
    const recent = await seedAbandoned(store.tenant, { minutes: 120, total: 240, items: [item] });
    await seedAbandoned(store.tenant, { minutes: 60 * 24 * 10, total: 60, email: "bia@example.test", phone: null });
    await seedAbandoned(store.tenant, { minutes: 10, total: 999 });

    await page.context().route("https://wa.me/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>wa</title>" }));
    await login(page, store.owner.email);
    await page.goto(SCREEN);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "Carrinhos abandonados", exact: true })).toBeVisible();
    await expect(main.getByTestId("abandoned-kpi-risk-value")).toHaveText(reais("R$ 300,00"));
    await expect(main.getByTestId("abandoned-kpi-count-value")).toHaveText("2");
    await expect(main.getByTestId("abandoned-kpi-rate-value")).toHaveText("—");
    await expect(main.getByTestId("abandoned-cart-row")).toHaveCount(2);
    await expect(main.getByText("R$ 999,00")).toHaveCount(0);
    await visual(page, info, "carrinhos-abandonados-lista");

    await main.getByRole("link", { name: "Últimos 7 dias" }).click();
    await expect(page).toHaveURL(/periodo=7/);
    await expect(main.getByTestId("abandoned-kpi-risk-value")).toHaveText(reais("R$ 240,00"));
    await expect(main.getByTestId("abandoned-cart-row")).toHaveCount(1);
    await expect(main.getByRole("link", { name: "Últimos 7 dias" })).toHaveAttribute("aria-current", "page");

    const row = main.getByTestId("abandoned-cart-row");
    await expect(row.getByTestId("abandoned-cart-contact")).toContainText("ana@example.test");
    await expect(row.getByTestId("abandoned-cart-contact")).toContainText("(11) 98765-4321");
    await hydrated(row.getByRole("button", { name: "Lembrar pelo WhatsApp" }));
    await row.getByRole("button", { name: "Lembrar pelo WhatsApp" }).click();
    const editor = row.getByRole("textbox");
    const original = await editor.inputValue();
    expect(original).toContain(`/retomar?c=${recent}&t=`);
    expect(original).toContain("7 dias");
    await editor.fill(`${original}\n\nTenho uma surpresa para você.`);
    const open = row.getByTestId("abandoned-cart-whatsapp");
    const href = (await open.getAttribute("href"))!;
    expect(href.startsWith("https://wa.me/5511987654321?text=")).toBe(true);
    expect(decodeURIComponent(href.split("?text=")[1]!)).toContain("Tenho uma surpresa para você.");
    await visual(page, info, "carrinhos-abandonados-mensagem");
    const [popup] = await Promise.all([page.waitForEvent("popup"), open.click()]);
    await popup.close();
    await expect.poll(async () => (await query("select reminded_at from public.abandoned_carts where id = $1", [recent])).rows[0].reminded_at, { message: "o lembrete foi anotado" }).not.toBeNull();
    await page.reload();
    await expect(main.getByTestId("abandoned-cart-row").getByText(/^Lembrado /)).toBeVisible();

    // A pessoa abre o link, compra, e o carrinho sai da lista e entra na taxa de recuperação.
    const resume = new URL(/(https?:\/\/\S+\/retomar\?\S+)/.exec(original)![1]!);
    const { context, page: buyer } = await customer(browser, String(info.project.use.baseURL));
    try {
      await resumeVia(buyer, resume);
      await expect(buyer).toHaveURL(/\/carrinho\?retomada=ok/);
      await expect(buyer.getByRole("main").getByTestId("cart-resume-notice")).toContainText("Pronto, seu carrinho voltou");
      await buyer.goto(`/loja/${store.slug}/checkout`);
      await buyer.route("**/api/address/cep?*", (route) => route.fulfill({ json: { status: "not_found" } }));
      await hydrated(buyer.getByLabel("Endereço", { exact: true }));
      await fillIdentity(buyer, `compra-${unique()}@example.test`);
      await finishWhatsappOrder(buyer);
      // Abrir o mesmo link depois do pedido: o carrinho já virou pedido.
      await buyer.goto(resume.pathname + resume.search);
      await expect(buyer.getByRole("main").getByTestId("cart-resume-notice")).toContainText("já virou um pedido");
    } finally {
      await context.close();
    }
    await page.goto(SCREEN);
    await expect(main.getByTestId("abandoned-kpi-recovered-value")).toHaveText("1");
    await expect(main.getByTestId("abandoned-kpi-rate-value")).toHaveText("100%");
    // Sobra só o carrinho antigo sem lembrete (de 10 dias, dentro dos 30): o recuperado saiu da lista e do valor em risco.
    await expect(main.getByTestId("abandoned-kpi-count-value")).toHaveText("1");
    await expect(main.getByTestId("abandoned-kpi-risk-value")).toHaveText(reais("R$ 60,00"));
    await expect(main.getByTestId("abandoned-cart-row")).toHaveCount(1);
    await expect(main.getByTestId("abandoned-cart-contact")).toContainText("bia@example.test");
    await visual(page, info, "carrinhos-abandonados-recuperado");
  });

  test("o painel passa no axe (claro e escuro) e não rola para o lado no celular", async ({ page }, info) => {
    test.setTimeout(120_000);
    const store = await createStore("k5-axe");
    const item = { productId: crypto.randomUUID(), variantId: null, name: "Camiseta Sintética com um nome bem comprido para testar quebra de linha", variantLabel: "Preto / M", quantity: 3 };
    await seedAbandoned(store.tenant, { minutes: 200, total: 359.7, email: "cliente.com.um.endereco.bem.comprido@example.test", items: [item] });
    await seedAbandoned(store.tenant, { minutes: 300, total: 89.9, email: "bia@example.test", phone: null, remindedMinutesAgo: 30 });
    await login(page, store.owner.email);
    await page.goto(SCREEN);
    const main = page.getByRole("main");
    await expect(main.getByTestId("abandoned-cart-row")).toHaveCount(2);
    await hydrated(main.getByRole("button", { name: "Lembrar pelo WhatsApp" }));
    await main.getByRole("button", { name: "Lembrar pelo WhatsApp" }).click();
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
      expect(result.violations, `${scheme}: ${JSON.stringify(result.violations.map((v) => v.id))}`).toEqual([]);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, "sem rolagem lateral").toBeLessThanOrEqual(0);
    await visual(page, info, "carrinhos-abandonados-layout");
  });

  test("link de retomada: refaz com o preço e o estoque de hoje; adulterado, de outra loja e de outra finalidade não abrem; não expõe dado de ninguém", async ({ page, browser }, info) => {
    test.setTimeout(240_000);
    const store = await createStore("k5-link");
    const product = await seedProduct(store.tenant, 10, 80);
    await seedAbandoned(store.tenant, { minutes: 120, total: 240, items: [{ productId: product.id, variantId: null, name: product.name, variantLabel: null, quantity: 3 }] });
    const { resume, forget } = await reminderMessage(page, store.owner);
    const base = String(info.project.use.baseURL);
    const otherTenant = (await query("select id from public.tenants where slug = $1", [otherSlug])).rows[0].id as string;
    const cartsOf = async (tenant: string) => (await query("select count(*)::int as n from public.carts where tenant_id = $1", [tenant])).rows[0].n as number;

    // R-1: abrir o link (ou a prévia dele no WhatsApp/e-mail) não muda nada: nenhum carrinho novo, nenhum cookie, o registro
    // continua apontando para o mesmo carrinho. A página só mostra o botão e nenhum dado de ninguém.
    const recordBefore = (await query("select id, cart_id from public.abandoned_carts where tenant_id = $1", [store.tenant])).rows[0] as { id: string; cart_id: string };
    const cartsAtStart = await cartsOf(store.tenant);
    const raw = await page.request.get(resume.pathname + resume.search, { maxRedirects: 0 });
    expect(raw.status()).toBe(200);
    expect(raw.headers()["set-cookie"] ?? "").not.toMatch(/cart/i);
    const html = await raw.text();
    expect(html).toContain("Retomar meu carrinho");
    expect(html).not.toMatch(/ana@example|5511987654321/);
    expect(html).not.toContain(product.name);
    expect(await cartsOf(store.tenant), "abrir o link não cria carrinho").toBe(cartsAtStart);
    expect((await query("select cart_id from public.abandoned_carts where id = $1", [recordBefore.id])).rows[0].cart_id, "abrir o link não troca o carrinho do registro").toBe(recordBefore.cart_id);

    // Preço e estoque de hoje: o produto subiu para 95 e sobraram 2 (eram 3 no carrinho).
    await query("update public.products set price = 95 where id = $1", [product.id]);
    await query("update public.product_inventory set stock_quantity = 2 where product_id = $1", [product.id]);
    const first = await customer(browser, base);
    try {
      await resumeVia(first.page, resume);
      await expect(first.page).toHaveURL(/retomada=partial/);
      const main = first.page.getByRole("main");
      await expect(main.getByTestId("cart-resume-notice")).toContainText("alguns itens mudaram");
      await expect(main.getByText(product.name).first()).toBeVisible();
      await expect(main.getByText(reais("R$ 95,00")).first()).toBeVisible();
      await expect(main.getByText(reais("R$ 80,00"))).toHaveCount(0);
      expect((await query("select quantity from public.cart_items ci join public.carts c on c.id = ci.cart_id join public.abandoned_carts a on a.cart_id = c.id where a.tenant_id = $1", [store.tenant])).rows[0].quantity).toBe(2);
      await visual(first.page, info, "carrinho-retomado-parcial");
      const axe = await new AxeBuilder({ page: first.page }).include('[data-testid="cart-resume-notice"]').withTags(TAGS).analyze();
      expect(axe.violations).toEqual([]);
    } finally {
      await first.context.close();
    }

    // Link adulterado, de outra loja, de outra finalidade, lixo: todos caem no carrinho com aviso e sem criar carrinho.
    const cartsBefore = await cartsOf(store.tenant);
    const otherBefore = await cartsOf(otherTenant);
    const flip = (value: string) => value.slice(0, -1) + (value.endsWith("A") ? "B" : "A");
    const c = resume.searchParams.get("c")!;
    const t = resume.searchParams.get("t")!;
    const forgetToken = forget.searchParams.get("t")!;
    const attempts: { path: string; expected: RegExp }[] = [
      { path: `/loja/${store.slug}/retomar?c=${c}&t=${flip(t)}`, expected: /retomada=invalid/ },
      { path: `/loja/${store.slug}/retomar?c=${c}&t=${forgetToken}`, expected: /retomada=invalid/ },
      { path: `/loja/${store.slug}/retomar?c=${crypto.randomUUID()}&t=${t}`, expected: /retomada=invalid/ },
      { path: `/loja/${store.slug}/retomar?c=nao-e-uuid&t=${t}`, expected: /retomada=invalid/ },
      { path: `/loja/${store.slug}/retomar`, expected: /retomada=invalid/ },
      { path: `/loja/${otherSlug}/retomar?c=${c}&t=${t}`, expected: /retomada=invalid/ },
    ];
    for (const attempt of attempts) {
      const guest = await customer(browser, base);
      try {
        await guest.page.goto(attempt.path);
        await expect(guest.page).toHaveURL(attempt.expected);
        await expect(guest.page.getByRole("main").getByTestId("cart-resume-notice")).toContainText("Não conseguimos abrir este link");
        await expect(guest.page.getByRole("main").getByRole("heading", { name: "Seu carrinho está vazio" })).toBeVisible();
      } finally {
        await guest.context.close();
      }
    }
    expect(await cartsOf(store.tenant), "link recusado não cria carrinho").toBe(cartsBefore);
    expect(await cartsOf(otherTenant), "a outra loja não ganhou carrinho").toBe(otherBefore);

    // Produto que saiu de venda: nada volta e o aviso explica.
    await query("update public.products set status = 'inactive' where id = $1", [product.id]);
    const last = await customer(browser, base);
    try {
      await resumeVia(last.page, resume);
      await expect(last.page).toHaveURL(/retomada=empty/);
      await expect(last.page.getByRole("main").getByTestId("cart-resume-notice")).toContainText("não estão mais disponíveis");
    } finally {
      await last.context.close();
    }
  });

  test("R-1: retomar funciona sem JavaScript: o toque no botão (POST) refaz o carrinho, guarda o cookie e leva ao carrinho", async ({ page, browser }, info) => {
    test.setTimeout(180_000);
    const store = await createStore("k5-semjs");
    const product = await seedProduct(store.tenant, 10, 80);
    const recordId = await seedAbandoned(store.tenant, { minutes: 120, total: 160, items: [{ productId: product.id, variantId: null, name: product.name, variantLabel: null, quantity: 2 }] });
    const { resume } = await reminderMessage(page, store.owner);
    const cartBefore = (await query("select cart_id from public.abandoned_carts where id = $1", [recordId])).rows[0].cart_id as string;
    const context = await browser.newContext({ baseURL: String(info.project.use.baseURL), javaScriptEnabled: false });
    try {
      const view = await context.newPage();
      await view.goto(resume.pathname + resume.search);
      await expect(view.getByRole("main").getByRole("heading", { name: "Seu carrinho está guardado" })).toBeVisible();
      expect((await context.cookies()).some((cookie) => /cart/i.test(cookie.name)), "abrir não guarda cookie de carrinho").toBe(false);
      // Acessibilidade e captura da página do botão num visitante com JavaScript (o axe roda no navegador); abrir não muda nada.
      const seen = await customer(browser, String(info.project.use.baseURL));
      try {
        await seen.page.goto(resume.pathname + resume.search);
        await expect(seen.page.getByRole("main").getByRole("button", { name: "Retomar meu carrinho" })).toBeVisible();
        await visual(seen.page, info, "retomar-carrinho-botao");
        const axe = await new AxeBuilder({ page: seen.page }).include("main").withTags(TAGS).analyze();
        expect(axe.violations, JSON.stringify(axe.violations.map((v) => v.id))).toEqual([]);
      } finally {
        await seen.context.close();
      }
      expect((await query("select cart_id from public.abandoned_carts where id = $1", [recordId])).rows[0].cart_id, "abrir duas vezes continua sem mudar nada").toBe(cartBefore);

      await view.getByRole("main").getByRole("button", { name: "Retomar meu carrinho" }).click();
      await expect(view).toHaveURL(/\/carrinho\?retomada=ok/);
      await expect(view.getByRole("main").getByTestId("cart-resume-notice")).toContainText("Pronto, seu carrinho voltou");
      await expect(view.getByRole("main").getByText(product.name).first()).toBeVisible();
      expect((await context.cookies()).some((cookie) => /cart/i.test(cookie.name)), "o toque guarda o cookie do carrinho refeito").toBe(true);
      const cartAfter = (await query("select cart_id from public.abandoned_carts where id = $1", [recordId])).rows[0].cart_id as string;
      expect(cartAfter).not.toBe(cartBefore);
      expect((await query("select quantity from public.cart_items where cart_id = $1", [cartAfter])).rows[0].quantity).toBe(2);
    } finally {
      await context.close();
    }
  });

  test("R-1: exclusão que falha no banco não confirma; a pessoa vê 'tente de novo' e, tentando de novo, apaga", async ({ page, browser }, info) => {
    test.setTimeout(180_000);
    const store = await createStore("k5-falha");
    await seedAbandoned(store.tenant, { minutes: 120, total: 100 });
    const { forget } = await reminderMessage(page, store.owner);
    const guest = await customer(browser, String(info.project.use.baseURL));
    // Falha real e local: tira do papel de serviço o direito de apagar a tabela só durante o teste (banco descartável).
    await query("revoke delete on public.abandoned_carts from service_role");
    try {
      const main = guest.page.getByRole("main");
      await guest.page.goto(forget.pathname + forget.search);
      const confirm = main.getByRole("button", { name: "Apagar meus dados" });
      await hydrated(confirm);
      await confirm.click();
      await expect(main.getByTestId("forget-cart-failed")).toContainText("Tente de novo");
      await expect(main.getByTestId("forget-cart-done")).toHaveCount(0);
      expect(await rowsOf(store.tenant), "nada foi apagado e a tela não disse que foi").toHaveLength(1);
      await visual(guest.page, info, "lembrete-apagar-falhou");

      await query("grant delete on public.abandoned_carts to service_role");
      await main.getByRole("button", { name: "Tentar de novo" }).click();
      await expect(main.getByTestId("forget-cart-done")).toContainText("Apagamos seu e-mail");
      expect(await rowsOf(store.tenant)).toHaveLength(0);
    } finally {
      await query("grant delete on public.abandoned_carts to service_role");
      await guest.context.close();
    }
  });

  test("exclusão pedida pelo cliente: abrir o link não apaga, confirmar apaga; link errado ou de outra loja não apaga", async ({ page, browser }, info) => {
    test.setTimeout(180_000);
    const store = await createStore("k5-lgpd");
    await seedAbandoned(store.tenant, { minutes: 120, total: 100 });
    const { forget } = await reminderMessage(page, store.owner);
    const base = String(info.project.use.baseURL);
    const guest = await customer(browser, base);
    try {
      const view = guest.page;
      const main = view.getByRole("main");
      await view.goto(forget.pathname + forget.search);
      await expect(main.getByRole("heading", { name: "Apagar meus dados do carrinho" })).toBeVisible();
      expect(await rowsOf(store.tenant), "só abrir o link (ou a prévia dele) não apaga").toHaveLength(1);
      await visual(view, info, "lembrete-apagar-confirmar");
      const axe = await new AxeBuilder({ page: view }).withTags(TAGS).analyze();
      expect(axe.violations, JSON.stringify(axe.violations.map((v) => v.id))).toEqual([]);

      const t = forget.searchParams.get("t")!;
      const c = forget.searchParams.get("c")!;
      for (const bad of [`/loja/${store.slug}/lembrete?c=${c}&t=${t.slice(0, -1)}${t.endsWith("A") ? "B" : "A"}`, `/loja/${otherSlug}/lembrete?c=${c}&t=${t}`, `/loja/${store.slug}/lembrete`]) {
        await view.goto(bad);
        await expect(main.getByTestId("forget-cart-invalid")).toBeVisible();
        await expect(main.getByRole("button", { name: "Apagar meus dados" })).toHaveCount(0);
      }
      expect(await rowsOf(store.tenant)).toHaveLength(1);

      await view.goto(forget.pathname + forget.search);
      const confirm = main.getByRole("button", { name: "Apagar meus dados" });
      await hydrated(confirm);
      await confirm.click();
      await expect(main.getByTestId("forget-cart-done")).toContainText("Apagamos seu e-mail");
      await visual(view, info, "lembrete-apagar-feito");
      expect(await rowsOf(store.tenant)).toHaveLength(0);
    } finally {
      await guest.context.close();
    }
  });

  test("RLS: outra loja não vê nem grava; função sem orders.view não vê; retenção de 30 dias", async ({ page }) => {
    test.setTimeout(180_000);
    const tid = await tenantId();
    const roleEmails = JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>;
    const userId = async (email: string) => (await query("select id from auth.users where email = $1", [email])).rows[0].id as string;
    const ownerId = await userId(process.env.E2E_OWNER_EMAIL!);
    const otherOwnerId = await userId(roleEmails.OTHER_OWNER!);
    const marker = `rls-${unique()}@example.test`;
    const mine = await seedAbandoned(tid, { minutes: 120, total: 50, email: marker });
    try {
      const countFor = async (actor: string) => (await query("select count(*)::int as n from public.abandoned_carts where contact_email = $1", [marker], actor)).rows[0].n as number;
      expect(await countFor(ownerId), "a loja dona vê").toBe(1);
      expect(await countFor(otherOwnerId), "a outra loja não vê").toBe(0);
      await expect(query("insert into public.abandoned_carts (tenant_id, cart_id, contact_email, consent_at, consent_version, total) values ($1, gen_random_uuid(), 'x@example.test', now(), 'v', 1)", [tid], otherOwnerId)).rejects.toThrow(/permission denied/);
      await expect(query("insert into public.abandoned_carts (tenant_id, cart_id, contact_email, consent_at, consent_version, total) values ($1, gen_random_uuid(), 'x@example.test', now(), 'v', 1)", [tid], ownerId)).rejects.toThrow(/permission denied/);
      await expect(query("update public.abandoned_carts set reminded_at = now() where id = $1", [mine], otherOwnerId)).rejects.toThrow(/permission denied/);
      await expect(query("delete from public.abandoned_carts where id = $1", [mine], otherOwnerId)).rejects.toThrow(/permission denied/);
      await expect(query("select public.abandoned_carts_purge(30)", [], ownerId)).rejects.toThrow(/permission denied/);
      expect((await rowsOf(tid)).some((r) => r.id === mine)).toBe(true);

      // Tela: o operador enxerga e age (orders.view + orders.update); o suporte, sem orders.view, não vê nada nem na tela nem no banco.
      await login(page, roleEmails.OPERATOR!);
      await page.goto(SCREEN);
      const main = page.getByRole("main");
      await expect(main.getByText(marker)).toBeVisible();
      await expect(main.getByRole("button", { name: "Lembrar pelo WhatsApp" })).toHaveCount(1);
      await page.context().clearCookies();
      await login(page, roleEmails.SUPPORT!);
      await page.goto(SCREEN);
      await expect(page.getByRole("main").getByRole("heading", { name: "Sem permissão" })).toBeVisible();
      await expect(page.getByRole("main").getByText(marker)).toHaveCount(0);
      expect(await countFor(await userId(roleEmails.SUPPORT!)), "sem orders.view a RLS não mostra nada").toBe(0);
      await page.context().clearCookies();
      await login(page, roleEmails.OTHER_OWNER!);
      await page.goto(SCREEN);
      await expect(page.getByRole("main").getByText(marker)).toHaveCount(0);

      // Retenção: 31 dias some, 29 dias fica.
      const old = await seedAbandoned(tid, { minutes: 31 * 24 * 60, total: 1, email: `velho-${unique()}@example.test` });
      const fresh = await seedAbandoned(tid, { minutes: 29 * 24 * 60, total: 1, email: `novo-${unique()}@example.test` });
      const removed = (await query("select public.abandoned_carts_purge(30) as n")).rows[0].n as number;
      expect(removed).toBeGreaterThanOrEqual(1);
      const ids = (await rowsOf(tid)).map((r) => r.id);
      expect(ids).not.toContain(old);
      expect(ids).toContain(fresh);
      await expect(query("select public.abandoned_carts_purge(0)")).rejects.toThrow(/invalid retention/);
    } finally {
      await query("delete from public.abandoned_carts where tenant_id = $1", [tid]);
    }
  });

  test("master desliga → some (aceite, tela, link de retomada; ficha mostra fora do plano); liga de novo → volta", async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    const tid = await tenantId();
    const planId = (await query("select plan_id from public.subscriptions where tenant_id = $1", [tid])).rows[0].plan_id as string;
    const managerEmail = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const managerId = (await query("select id from auth.users where email = $1", [managerEmail])).rows[0].id as string;
    const enabled = async () =>
      Boolean((await query("select exists (select 1 from public.plan_features pf join public.features f on f.id = pf.feature_id where pf.plan_id = $1 and f.key = 'abandoned_cart_recovery') as on_", [planId])).rows[0].on_);
    const masterContext = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const masterPage = await masterContext.newPage();
    const buyerContext = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const buyer = await buyerContext.newPage();
    try {
      expect(await enabled()).toBe(true);
      const product = (await query("select id, slug from public.products where tenant_id = $1 and slug = 'principal'", [tid])).rows[0] as { id: string; slug: string };
      await seedAbandoned(tid, { minutes: 120, total: 100, items: [{ productId: product.id, variantId: null, name: "Produto E2E principal", variantLabel: null, quantity: 1 }] });
      await resetCheckoutRateLimit();
      await buyerAdds(buyer, sharedSlug, product.slug);
      await openCheckout(buyer, sharedSlug);
      await expect(consentBox(buyer)).toBeVisible();

      await login(page);
      await page.goto(SCREEN);
      await expect(page.getByRole("main").getByTestId("abandoned-cart-row")).toHaveCount(1);
      const row = page.getByRole("main").getByTestId("abandoned-cart-row");
      await hydrated(row.getByRole("button", { name: "Lembrar pelo WhatsApp" }));
      await row.getByRole("button", { name: "Lembrar pelo WhatsApp" }).click();
      const resume = new URL(/(https?:\/\/\S+\/retomar\?\S+)/.exec(await row.getByRole("textbox").inputValue())![1]!);

      await login(masterPage, managerEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
      await masterPage.goto(`/master/lojas/${tid}`);
      await expect(masterPage.getByRole("main").getByTestId("store-abandoned-carts")).toContainText("Liberada pelo plano");
      await expect(masterPage.getByRole("main").getByTestId("store-abandoned-carts-counts")).toContainText("nunca o contato do cliente");
      await visual(masterPage, info, "master-ficha-carrinhos-ligada");

      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, false);
      await expect.poll(enabled, { message: "o master salvou o recurso desligado" }).toBe(false);
      await visual(masterPage, info, "master-matriz-carrinhos-desligada");

      await openCheckout(buyer, sharedSlug);
      await expect(buyer.getByRole("main").getByRole("heading", { name: "Identificação" })).toBeVisible();
      await expect(consentBox(buyer)).toHaveCount(0);
      await page.goto(SCREEN);
      await expect(page.getByRole("main").getByTestId("abandoned-carts-not-in-plan")).toBeVisible();
      await expect(page.getByRole("main").getByTestId("abandoned-cart-row")).toHaveCount(0);
      await visual(page, info, "carrinhos-abandonados-fora-do-plano");
      const guest = await customer(browser, String(info.project.use.baseURL));
      try {
        await guest.page.goto(resume.pathname + resume.search);
        await expect(guest.page).toHaveURL(/retomada=invalid/);
      } finally {
        await guest.context.close();
      }
      await masterPage.goto(`/master/lojas/${tid}`);
      await expect(masterPage.getByRole("main").getByTestId("store-abandoned-carts")).toContainText("Fora do plano");

      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, true);
      await expect.poll(enabled, { message: "o master religou o recurso" }).toBe(true);
      await openCheckout(buyer, sharedSlug);
      await expect(consentBox(buyer)).toBeVisible();
      await page.goto(SCREEN);
      await expect(page.getByRole("main").getByTestId("abandoned-cart-row")).toHaveCount(1);
    } finally {
      if (!(await enabled())) await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, true).catch(() => undefined);
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
      await query("delete from public.abandoned_carts where tenant_id = $1", [tid]);
      await masterContext.close();
      await buyerContext.close();
    }
  });
});
