import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { hydrated, login, masterSetPlanFeature, query, tenantId, unique, visual } from "./local-commerce";

/**
 * JON-273 parte B — calculadora de preço e lucro por canal. Supabase local descartável, dados sintéticos, uma loja nova por
 * teste (regras e custos não vazam entre os casos). Prova: modo "tenho o preço" com a cascata centavo a centavo (custo médio do
 * estoque + regra de Margem da loja), modo "quero esta margem" com arredondamento e a volta (o preço sugerido devolve a margem),
 * conta impossível, comparação entre canais, aviso de faixa (R$ 79,90 contra R$ 80,00), canal sem taxa pedindo preenchimento,
 * produto por link e por busca, cotações só no navegador, permissão e outra loja, atalhos "Simular preço", celular sem rolagem
 * lateral com resumo fixo, axe AA claro e escuro, e "master desliga → some" pela matriz.
 * O recurso `price_calculator` vem do rascunho supabase/migrations/20270102132000_price_calculator.sql: sem ele estes casos ficam pulados.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const FEATURE_NAME = "Calculadora de preço e lucro";
const SCREEN = "/painel/financeiro/calculadora";
const apiUrl = () => process.env.NEXT_PUBLIC_SUPABASE_URL!;
/** Valores em reais com o espaço que o navegador usa entre "R$" e o número. */
const reais = (text: string) => new RegExp(text.replace("R$ ", "R\\$\\s"));

test.beforeEach(async () => {
  const applied = (await query("select count(*)::int as n from public.features where key = 'price_calculator'")).rows[0].n as number;
  test.skip(applied === 0, "Rascunho supabase/migrations/20270102132000_price_calculator.sql não aplicado.");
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
  const tenant = (
    await query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
       values ('Loja Exemplo Sintética', $1, $2, 'active', now(), 'whatsapp', '11999999999') returning id`,
      [`calc-${unique()}`, owner.userId],
    )
  ).rows[0].id as string;
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenant, owner.userId]);
  await query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenant]);
  return { tenant, owner };
}

async function addMember(tenant: string, role: string) {
  const member = await createAccount(role.toLowerCase());
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = $3", [tenant, member.userId, role]);
  return member;
}

/** Regra do Mercado Livre da loja: 14% de comissão, R$ 5,00 de taxa fixa e R$ 6,00 de frete (a mesma conta do teste unitário). */
async function mercadoLivreRule(tenant: string, ownerId: string) {
  await query("select public.margin_save_fee_rule($1, 'mercadolivre', 1400, 500, 600, false, true)", [tenant], ownerId);
}

async function product(tenant: string, name: string, price: number, costCents: number | null) {
  const id = (await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, $4, 'active') returning id", [tenant, name, `calc-${unique()}`, price])).rows[0].id as string;
  await query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity, average_cost_cents) values ($1, $2, null, 10, $3)", [tenant, id, costCents]);
  return id;
}

async function ready(page: Page) {
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Calculadora de preço", exact: true })).toBeVisible();
  await hydrated(main.getByTestId("calc-cost"));
  return main;
}

const cents = async (main: ReturnType<Page["getByRole"]>, id: string) => Number(await main.getByTestId(id).getAttribute("data-cents"));

test.describe("Calculadora de preço e lucro", () => {
  test("produto pré-preenchido: custo médio do estoque + regra de Margem dão a cascata centavo a centavo, com semáforo", async ({ page }, info) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("calc-preco");
    await mercadoLivreRule(tenant, owner.userId);
    const camiseta = await product(tenant, `Camiseta Sintética ${unique()}`, 100, 4000);

    await login(page, owner.email);
    await page.goto(`${SCREEN}?produto=${camiseta}`);
    const main = await ready(page);

    await expect(main.getByTestId("calc-cost")).toHaveValue("40,00");
    await expect(main.getByTestId("calc-price")).toHaveValue("100,00");
    await expect(main.getByTestId("calc-product-selected")).toContainText("Camiseta Sintética");
    await expect(main.getByText("Preenchido com o custo médio do seu estoque")).toBeVisible();

    await main.getByTestId("calc-packaging").fill("2");
    await main.getByTestId("calc-tax").fill("4");
    await main.getByTestId("calc-channel-mercadolivre").click();
    await expect(main.getByTestId("calc-channel-note")).toContainText("Sua regra de Margem");

    // 100,00 − 40,00 − 2,00 − comissão 14,00 − taxa 5,00 − frete 6,00 − imposto 4,00 = 29,00
    await expect(main.getByTestId("calc-result-profit")).toHaveAttribute("data-cents", "2900");
    await expect(main.getByTestId("calc-row-commission")).toHaveAttribute("data-cents", "-1400");
    await expect(main.getByTestId("calc-row-fixed")).toHaveAttribute("data-cents", "-500");
    await expect(main.getByTestId("calc-row-shipping")).toHaveAttribute("data-cents", "-600");
    await expect(main.getByTestId("calc-row-tax")).toHaveAttribute("data-cents", "-400");
    await expect(main.getByTestId("calc-row-cost")).toHaveAttribute("data-cents", "-4000");
    await expect(main.getByTestId("calc-result-margin")).toHaveText("29%");
    await expect(main.getByTestId("calc-result-markup")).toContainText("2,5");
    await expect(main.getByTestId("calc-result-level")).toHaveAttribute("data-level", "good");

    // Semáforo: prejuízo (vermelho) e abaixo do mínimo do lojista (amarelo).
    await main.getByTestId("calc-price").fill("30");
    await expect(main.getByTestId("calc-result-level")).toHaveAttribute("data-level", "loss");
    await main.getByTestId("calc-price").fill("100");
    await main.getByTestId("calc-minimum").fill("50");
    await expect(main.getByTestId("calc-result-level")).toHaveAttribute("data-level", "low");

    // Campo inválido: avisa e não inventa resultado.
    await main.getByTestId("calc-tax").fill("abc");
    await expect(main.getByTestId("calc-invalid")).toBeVisible();
    await expect(main.getByTestId("calc-tax")).toHaveAttribute("aria-invalid", "true");
    await visual(page, info, "calculadora-campo-invalido");
  });

  test("quero esta margem: preço sugerido com ,90 devolve a margem pedida; conta impossível avisa; compara os canais", async ({ page }, info) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("calc-margem");
    await mercadoLivreRule(tenant, owner.userId);
    const camiseta = await product(tenant, `Camiseta Sintética ${unique()}`, 100, 4000);

    await login(page, owner.email);
    await page.goto(`${SCREEN}?produto=${camiseta}`);
    const main = await ready(page);
    await main.getByTestId("calc-packaging").fill("2");
    await main.getByTestId("calc-tax").fill("4");
    await main.getByTestId("calc-channel-mercadolivre").click();

    await main.getByTestId("calc-mode-margin").click();
    await main.getByTestId("calc-margin").fill("20");
    await main.getByTestId("calc-rounding").selectOption("90");
    const suggested = await cents(main, "calc-result-price");
    expect(suggested % 100).toBe(90);
    const profit = await cents(main, "calc-result-profit");
    expect(profit * 100, "a margem pedida foi atingida").toBeGreaterThanOrEqual(20 * suggested);
    await expect(main.getByTestId("calc-result-margin")).not.toHaveText("—");
    await visual(page, info, "calculadora-quero-margem");

    // A volta: no outro modo, o preço sugerido devolve exatamente o mesmo lucro.
    await main.getByTestId("calc-mode-price").click();
    await main.getByTestId("calc-price").fill((suggested / 100).toFixed(2).replace(".", ","));
    await expect(main.getByTestId("calc-result-profit")).toHaveAttribute("data-cents", String(profit));

    // Comparação: a mesma peça em cada canal, com o mesmo preço.
    for (const key of ["site", "pos", "mercadolivre", "shopee"]) await expect(main.locator(`[data-channel-row="${key}"]`)).toHaveCount(1);
    const siteProfit = Number(await main.locator('[data-channel-row="site"]').getByTestId("calc-compare-profit").getAttribute("data-cents"));
    const mlProfit = Number(await main.locator('[data-channel-row="mercadolivre"]').getByTestId("calc-compare-profit").getAttribute("data-cents"));
    expect(siteProfit).toBeGreaterThan(mlProfit);

    // No modo margem, o canal com taxa maior pede preço maior.
    await main.getByTestId("calc-mode-margin").click();
    const sitePrice = Number(await main.locator('[data-channel-row="site"]').getByTestId("calc-compare-price").getAttribute("data-cents"));
    const mlPrice = Number(await main.locator('[data-channel-row="mercadolivre"]').getByTestId("calc-compare-price").getAttribute("data-cents"));
    expect(mlPrice).toBeGreaterThan(sitePrice);

    // Conta impossível: comissão 14% + imposto 4% + margem 90% passa de 100%.
    await main.getByTestId("calc-margin").fill("90");
    await expect(main.getByTestId("calc-impossible")).toHaveText("Com essas taxas, essa margem não é possível. Diminua a margem ou as taxas.");
    await expect(main.getByTestId("calc-result-profit")).toHaveCount(0);
    await expect(main.locator('[data-channel-row="mercadolivre"]').getByTestId("calc-compare-impossible")).toBeVisible();
    await visual(page, info, "calculadora-margem-impossivel");
  });

  test("faixa de preço: R$ 79,90 contra R$ 80,00 mostra o resultado dos dois lados; canal sem taxa pede o preenchimento", async ({ page }, info) => {
    test.setTimeout(150_000);
    const { owner } = await createStore("calc-faixa");

    await login(page, owner.email);
    await page.goto(SCREEN);
    const main = await ready(page);
    await main.getByTestId("calc-cost").fill("30");
    await main.getByTestId("calc-mode-price").click();
    await main.getByTestId("calc-price").fill("79,90");

    // Shopee começa na referência (datada, editável): até 79,99 → 20% + R$ 4,50; de R$ 80 a 99,99 → 14% + R$ 16.
    await main.getByTestId("calc-channel-shopee").click();
    await expect(main.getByTestId("calc-channel-note")).toContainText("31/12/2026");
    await expect(main.getByTestId("calc-channel-note")).toContainText("Confira no painel da Shopee");
    await expect(main.getByTestId("calc-band-row")).toHaveCount(4);
    const notice = main.getByTestId("calc-band-notice");
    await expect(notice).toContainText("logo abaixo");
    await expect(notice).toContainText(reais("R$ 80,00"));
    // 79,99: 79,99 − 30,00 − 16,00 (20%) − 4,50 = 29,49 · 80,00: 80,00 − 30,00 − 11,20 (14%) − 16,00 = 22,80
    await expect(notice).toContainText(reais("R$ 79,99"));
    await expect(notice).toContainText(reais("R$ 29,49"));
    await expect(notice).toContainText(reais("R$ 22,80"));
    await visual(page, info, "calculadora-faixa");

    // A faixa é do lojista: corrigir o valor muda a conta (campo editável, não tabela escondida). 79,99 − 30,00 − 16,00 − 9,00 = 24,99
    await main.getByTestId("calc-band-row").first().getByTestId("calc-band-fixed").fill("9");
    await expect(main.getByTestId("calc-band-notice")).toContainText(reais("R$ 24,99"));
    // Preço longe da divisa: sem aviso.
    await main.getByTestId("calc-price").fill("150");
    await expect(main.getByTestId("calc-band-notice")).toHaveCount(0);

    // Mercado Livre sem regra nem valores: pede o preenchimento, não finge lucro, e leva para Margem.
    await main.getByTestId("calc-channel-mercadolivre").click();
    await expect(main.getByTestId("calc-channel-incomplete")).toBeVisible();
    await expect(main.getByTestId("calc-result-incomplete")).toContainText("Faltam as taxas de Mercado Livre");
    await expect(main.locator('[data-channel-row="mercadolivre"]').getByTestId("calc-compare-incomplete")).toBeVisible();
    await expect(main.locator('[data-channel-row="mercadolivre"]').getByTestId("calc-compare-profit")).toHaveCount(0);
    await expect(main.getByTestId("calc-channel-note")).toContainText("mar/2026");
    await expect(main.getByRole("link", { name: "Financeiro → Margem" })).toHaveAttribute("href", "/painel/financeiro/margem");
    // Site e balcão não pedem taxa.
    await expect(main.locator('[data-channel-row="site"]').getByTestId("calc-compare-profit")).toBeVisible();
    await main.getByTestId("calc-commission").fill("12");
    await expect(main.getByTestId("calc-channel-incomplete")).toHaveCount(0);
  });

  test("busca de produto: preenche o custo médio; sem custo registrado avisa e deixa digitar", async ({ page }) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("calc-busca");
    const tag = unique();
    await product(tenant, `Livro Sintético ${tag}`, 60, 2700);
    await product(tenant, `Garrafa Sintética ${tag}`, 40, null);

    await login(page, owner.email);
    await page.goto(SCREEN);
    const main = await ready(page);
    await main.getByTestId("calc-product-search").fill(`Livro Sintético ${tag}`);
    await main.getByTestId("calc-product-search-button").click();
    const option = main.getByTestId("calc-product-option");
    await expect(option).toHaveCount(1);
    await expect(option).toContainText("custo");
    await option.click();
    await expect(main.getByTestId("calc-cost")).toHaveValue("27,00");
    // Sem produto a tela abre em "Quero esta margem"; o preço do produto escolhido já está guardado para o outro modo.
    await main.getByTestId("calc-mode-price").click();
    await expect(main.getByTestId("calc-price")).toHaveValue("60,00");

    await main.getByTestId("calc-product-search").fill(`Garrafa Sintética ${tag}`);
    await main.getByTestId("calc-product-search-button").click();
    await expect(main.getByTestId("calc-product-option")).toContainText("sem custo registrado");
    await main.getByTestId("calc-product-option").click();
    await expect(main.getByTestId("calc-cost")).toHaveValue("27,00");
    await expect(main.getByText("Preenchido com o custo médio do seu estoque")).toHaveCount(0);

    await main.getByTestId("calc-product-search").fill(`nada-${tag}`);
    await main.getByTestId("calc-product-search-button").click();
    await expect(main.getByTestId("calc-product-empty")).toBeVisible();
  });

  test("cotações ficam só no navegador: guardar, recarregar, abrir e apagar; nada vai ao servidor", async ({ page }) => {
    test.setTimeout(150_000);
    const { owner } = await createStore("calc-cotacao");
    const writes: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET" && new URL(request.url()).pathname.startsWith("/painel/financeiro/calculadora")) writes.push(`${request.method()} ${request.url()}`);
    });

    await login(page, owner.email);
    await page.goto(SCREEN);
    let main = await ready(page);
    await main.getByTestId("calc-cost").fill("40");
    await main.getByTestId("calc-mode-margin").click();
    await main.getByTestId("calc-margin").fill("25");
    await main.getByTestId("calc-save").click();
    await expect(main.getByTestId("calc-saved-note")).toHaveText("Cotação guardada neste navegador.");
    await main.getByTestId("calc-margin").fill("30");
    await main.getByTestId("calc-save").click();
    await expect(main.getByTestId("calc-quote")).toHaveCount(2);

    await page.reload();
    main = await ready(page);
    await expect(main.getByTestId("calc-quote")).toHaveCount(2);
    await main.getByTestId("calc-quote").last().getByTestId("calc-quote-open").click();
    await expect(main.getByTestId("calc-margin")).toHaveValue("25");
    await main.getByTestId("calc-quote").first().getByTestId("calc-quote-delete").click();
    await expect(main.getByTestId("calc-quote")).toHaveCount(1);

    // Cada loja tem a sua lista (o navegador pode ter várias lojas).
    const keys = await page.evaluate(() => Object.keys(window.localStorage).filter((key) => key.startsWith("os:calc:")));
    expect(keys.every((key) => /^os:calc:(quotes|minimum):[0-9a-f-]{36}$/.test(key))).toBe(true);
    expect(writes, "a calculadora não grava nada no servidor").toEqual([]);
  });

  test("permissão e outra loja: o caixa não lê nada; produto de outra loja por link não preenche", async ({ page, browser }, info) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("calc-perm");
    await mercadoLivreRule(tenant, owner.userId);
    const operator = await addMember(tenant, "OPERATOR");
    const other = await createStore("calc-outra");
    const foreign = await product(other.tenant, `Produto da outra loja ${unique()}`, 99, 5555);

    await login(page, operator.email);
    const response = await page.goto(SCREEN);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("main").getByText("Sem permissão")).toBeVisible();
    await expect(page.getByRole("main").getByTestId("calc-cost")).toHaveCount(0);
    const html = await page.content();
    for (const secret of ["calc-cost", "data-cents", "14%", "Sua regra de Margem"]) expect(html, secret).not.toContain(secret);

    const context = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const ownerPage = await context.newPage();
    try {
      await login(ownerPage, owner.email);
      await ownerPage.goto(`${SCREEN}?produto=${foreign}`);
      const main = await ready(ownerPage);
      await expect(main.getByTestId("calc-product-selected")).toHaveCount(0);
      await expect(main.getByTestId("calc-cost")).toHaveValue("");
      expect(await ownerPage.content()).not.toContain("5555");
    } finally {
      await context.close();
    }
  });

  test("atalhos Simular preço: Margem, produto e cadastro; quem não pode ver a margem não os vê", async ({ page, browser }, info) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("calc-atalho");
    const camiseta = await product(tenant, `Camiseta Sintética ${unique()}`, 100, 4000);
    const operator = await addMember(tenant, "OPERATOR");

    await login(page, owner.email);
    await page.goto("/painel/financeiro/margem");
    await page.getByRole("main").getByTestId("margin-simulate-price").click();
    await expect(page).toHaveURL(new RegExp(`${SCREEN}$`));
    await expect(page.getByRole("main").getByRole("link", { name: "Calculadora de preço" }).first()).toBeVisible();

    await page.goto(`/painel/produtos/${camiseta}/editar`);
    await expect(page.getByRole("main").getByTestId("product-simulate-price")).toHaveAttribute("href", `${SCREEN}?produto=${camiseta}`);
    await expect(page.getByRole("main").getByTestId("product-form-simulate-price")).toHaveAttribute("target", "_blank");
    await page.goto("/painel/produtos/novo");
    await expect(page.getByRole("main").getByTestId("product-form-simulate-price")).toHaveAttribute("href", SCREEN);

    const context = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const operatorPage = await context.newPage();
    try {
      await login(operatorPage, operator.email);
      await operatorPage.goto(`/painel/produtos/${camiseta}/editar`);
      await expect(operatorPage.getByRole("main").getByTestId("product-simulate-price")).toHaveCount(0);
      await expect(operatorPage.getByRole("main").getByTestId("product-form-simulate-price")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("celular: sem rolagem lateral, resumo fixo embaixo com o resultado; no desktop o resumo fixo some", async ({ page }, info) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("calc-celular");
    await mercadoLivreRule(tenant, owner.userId);
    const camiseta = await product(tenant, `Camiseta Sintética ${unique()}`, 100, 4000);

    await login(page, owner.email);
    await page.goto(`${SCREEN}?produto=${camiseta}`);
    const main = await ready(page);
    await main.getByTestId("calc-channel-mercadolivre").click();
    await expect(main.getByTestId("calc-result-profit")).toHaveAttribute("data-cents", /^-?\d+$/);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, "sem rolagem horizontal").toBeLessThanOrEqual(0);

    const bar = main.getByTestId("calc-summary-bar");
    if (info.project.name === "chromium") {
      await expect(bar).toBeHidden();
    } else {
      await expect(bar).toBeVisible();
      const profit = await cents(main, "calc-result-profit");
      await expect(bar.getByTestId("calc-summary-profit")).toHaveText(reais(`R$ ${(profit / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`));
      // O resumo fica acima do menu do celular e não o cobre.
      const barBox = (await bar.boundingBox())!;
      const nav = (await page.getByRole("navigation", { name: "Menu do celular" }).boundingBox())!;
      expect(barBox.y + barBox.height).toBeLessThanOrEqual(nav.y + 1);
      await main.getByTestId("calc-mode-margin").click();
      await main.getByTestId("calc-margin").fill("95");
      await expect(bar.getByTestId("calc-summary-empty")).toContainText("Margem impossível");
    }
    await visual(page, info, "calculadora-resultado");
  });

  test("axe AA claro e escuro, com resultado, faixa e comparação na tela", async ({ page }, info) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("calc-axe");
    await mercadoLivreRule(tenant, owner.userId);
    const camiseta = await product(tenant, `Camiseta Sintética ${unique()}`, 79.9, 3000);

    await login(page, owner.email);
    await page.goto(`${SCREEN}?produto=${camiseta}`);
    const main = await ready(page);
    await main.getByTestId("calc-channel-shopee").click();
    await expect(main.getByTestId("calc-band-notice")).toBeVisible();
    await main.getByTestId("calc-save").click();
    await expect(main.getByTestId("calc-quote")).toHaveCount(1);

    const settle = () => page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation instanceof CSSTransition).map((animation) => animation.finished.catch(() => undefined))));
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      await settle();
      await visual(page, info, `calculadora-${scheme}`);
      const result = await new AxeBuilder({ page }).include("main").withTags(TAGS).analyze();
      expect(result.violations.map((violation) => `${scheme}: ${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    }
  });

  test("master desliga → some (tela avisa e os atalhos saem; ficha da loja mostra fora do plano); liga de novo → volta", async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    const tid = await tenantId();
    const planId = (await query("select plan_id from public.subscriptions where tenant_id = $1", [tid])).rows[0].plan_id as string;
    const managerEmail = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const managerId = (await query("select id from auth.users where email = $1", [managerEmail])).rows[0].id as string;
    const enabled = async () =>
      Boolean((await query("select exists (select 1 from public.plan_features pf join public.features f on f.id = pf.feature_id where pf.plan_id = $1 and f.key = 'price_calculator') as on", [planId])).rows[0].on);
    const context = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const masterPage = await context.newPage();
    try {
      expect(await enabled()).toBe(true);
      await login(page);
      await page.goto(SCREEN);
      await ready(page);
      await page.goto("/painel/financeiro/margem");
      await expect(page.getByRole("main").getByTestId("margin-simulate-price")).toBeVisible();

      await login(masterPage, managerEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
      await masterPage.goto(`/master/lojas/${tid}`);
      await expect(masterPage.getByRole("main").getByTestId("store-price-calculator")).toContainText("Liberada pelo plano");
      await visual(masterPage, info, "master-ficha-calculadora-ligada");

      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, false);
      await expect.poll(enabled, { message: "o master salvou o recurso desligado" }).toBe(false);
      await visual(masterPage, info, "master-matriz-calculadora-desligada");

      await page.goto(SCREEN);
      const main = page.getByRole("main");
      await expect(main.getByTestId("price-calculator-not-in-plan")).toBeVisible();
      await expect(main.getByTestId("calc-cost")).toHaveCount(0);
      await expect(main.getByRole("link", { name: "Ver planos" })).toHaveAttribute("href", "/painel/assinatura");
      await visual(page, info, "calculadora-fora-do-plano");
      await page.goto("/painel/financeiro/margem");
      await expect(page.getByRole("main").getByTestId("margin-simulate-price")).toHaveCount(0);
      await page.goto("/painel/produtos/novo");
      await expect(page.getByRole("main").getByTestId("product-form-simulate-price")).toHaveCount(0);
      await masterPage.goto(`/master/lojas/${tid}`);
      await expect(masterPage.getByRole("main").getByTestId("store-price-calculator")).toContainText("Fora do plano");

      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, true);
      await expect.poll(enabled, { message: "o master religou o recurso" }).toBe(true);
      await page.goto(SCREEN);
      await ready(page);
      await page.goto("/painel/financeiro/margem");
      await expect(page.getByRole("main").getByTestId("margin-simulate-price")).toBeVisible();
    } finally {
      if (!(await enabled())) await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, true).catch(() => undefined);
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
      await context.close();
    }
  });
});

