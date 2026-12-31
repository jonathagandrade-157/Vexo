import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { hydrated, login, query, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-259 — "Nesta venda sobrou R$ X" no comprovante do balcão e no pedido, com
 * Supabase local descartável e dados sintéticos. Uma loja nova por teste.
 *
 * - Balcão: um item com custo e outro sem. O bloco mostra o valor do banco com a conta aberta,
 *   avisa "Falta o custo de 1 item" com atalho para o produto, e informar o custo ali mesmo
 *   completa o lucro. O recibo do cliente não traz custo nem lucro, e o bloco não sai na impressão.
 * - Pedido do site: antes do pagamento diz quando o lucro aparece; depois mostra a conta.
 * - Permissão: o caixa (sem permissão do financeiro) não vê o bloco nem a conta no HTML; outra loja
 *   não abre o pedido.
 * - Falha de leitura: diz que não deu para calcular (nunca um valor), e se recupera.
 * - Pedido de marketplace (JON-273): mesma conta, com comissão, taxa fixa e frete da regra vigente na data
 *   da venda; sem regra naquela data diz "Sem regra de taxa para este canal" com atalho para a Margem (nunca R$ 0,00);
 *   antes de pago diz quando o lucro aparece; o caixa e outra loja não leem.
 *
 * Locators estritos buscam dentro do <main> (cópia oculta do streaming, JON-256).
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const apiUrl = () => process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ADDRESS = { zip: "01310100", street: "Av. Paulista", number: "1000", complement: null, neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };
/** Valores em reais com o espaço que o navegador usa entre "R$" e o número. */
const reais = (text: string) => new RegExp(text.replace("R$ ", "R\\$\\s"));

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
      [`lucro-${unique()}`, owner.userId],
    )
  ).rows[0].id as string;
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenant, owner.userId]);
  await query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenant]);
  await query("update public.shipping_settings set enabled = false where tenant_id = $1", [tenant]);
  return { tenant, owner };
}

async function addMember(tenant: string, role: string) {
  const member = await createAccount(role.toLowerCase());
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = $3", [tenant, member.userId, role]);
  return member;
}

/** Livro (R$ 60, custo médio R$ 27) e garrafa (R$ 40, sem custo), com regra de 2% + R$ 0,50 no balcão. */
async function seedCatalog(tenant: string, ownerId: string) {
  await query("select public.margin_save_fee_rule($1, 'pos', 200, 50, 0, false, true)", [tenant], ownerId);
  const book = (await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Livro Sintético', $2, 60, 'active') returning id", [tenant, "livro-" + unique()])).rows[0].id as string;
  const bottle = (await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Garrafa Sintética', $2, 40, 'active') returning id", [tenant, "garrafa-" + unique()])).rows[0].id as string;
  await query("insert into public.product_inventory (tenant_id, product_id, stock_quantity, average_cost_cents) values ($1, $2, 20, 2700), ($1, $3, 20, null)", [tenant, book, bottle]);
  return { book, bottle };
}

/** O caixa vende 1 livro e 2 garrafas (R$ 140,00): sobra 14.000 − 2.700 (só o livro) − 330 de taxas = R$ 109,70. */
async function posSale(tenant: string, operatorId: string, products: { book: string; bottle: string }) {
  const session = (await query("select public.pos_open_cash_session($1, 0) as id", [tenant], operatorId)).rows[0].id as string;
  const sale = (
    await query("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, 140) as r", [
      tenant,
      session,
      randomUUID(),
      JSON.stringify([{ product_id: products.book, quantity: 1 }, { product_id: products.bottle, quantity: 2 }]),
    ], operatorId)
  ).rows[0].r as { saleId: string };
  return sale.saleId;
}

/** Pedido do site de verdade (carrinho + compra), com 2 livros: R$ 120,00. Ainda sem pagamento. */
async function siteOrder(tenant: string, book: string) {
  const cartId = randomUUID();
  const ownerHash = randomUUID().replaceAll("-", "").padEnd(64, "0");
  await query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, tenant, ownerHash]);
  await query("insert into public.cart_items (cart_id, tenant_id, product_id, variant_id, quantity) values ($1, $2, $3, null, 2)", [cartId, tenant, book]);
  await query(
    `select public.checkout_cart_secure($1::uuid, $2::uuid, $3::text, 'Cliente site', 'site@example.test', '+5511999999999', $4::jsonb, 'whatsapp', 'external', 'pix', null::numeric,
       'none', null::uuid, null::numeric, null::text, null::text, null::numeric, null::integer)`,
    [tenant, cartId, ownerHash, JSON.stringify(ADDRESS)],
  );
  return (await query("select id from public.orders where tenant_id = $1 order by created_at desc limit 1", [tenant])).rows[0].id as string;
}

/**
 * Pedido do Mercado Livre (JON-273): 2 livros a R$ 60,00 = R$ 120,00. Com a regra de 14% + R$ 5,00 + frete de R$ 6,00,
 * sobra 12.000 − 5.400 (custo) − 1.680 − 500 − 600 = R$ 38,20. `daysAgo` vende antes de a regra existir.
 */
async function channelOrder(tenant: string, ownerId: string, book: string, opts: { daysAgo?: number; status?: string; withRule?: boolean } = {}) {
  const account = `ML-${unique()}`;
  const connection = (
    await query("select public.sales_channel_connect($1, 'mercadolivre', $2, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id", [tenant, account])
  ).rows[0].id as string;
  await query(
    `insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, external_variation_id, product_id, variant_id)
     values ($1, 'mercadolivre', $2, 'MLB-E2E', '', $3, null)`,
    [tenant, account, book],
  );
  if (opts.withRule !== false) await query("select public.margin_save_fee_rule($1, 'mercadolivre', 1400, 500, 600, true, true)", [tenant], ownerId);
  const id = (
    await query(
      `insert into public.sales_channel_orders (tenant_id, connection_id, channel, external_account_id, external_order_id, external_status, vexo_status, currency, total_amount, paid_amount, ordered_at)
       values ($1, $2, 'mercadolivre', $3, $4, 'paid', $5, 'BRL', 120, 120, now() - make_interval(days => $6::int)) returning id`,
      [tenant, connection, account, `ML-E2E-${unique()}`, opts.status ?? "PAID", opts.daysAgo ?? 0],
    )
  ).rows[0].id as string;
  await query(
    `insert into public.sales_channel_order_items (order_id, tenant_id, position, external_item_id, external_variation_id, title, quantity, unit_price, currency)
     values ($1, $2, 1, 'MLB-E2E', null, 'Livro', 2, 60, 'BRL')`,
    [id, tenant],
  );
  return id;
}

const block = (page: import("@playwright/test").Page) => page.getByRole("main").getByTestId("sale-profit");

test.describe("lucro desta venda", () => {
  test("balcão: valor com a conta aberta, custo que falta com atalho, informar o custo completa, e o recibo do cliente não traz nada disso", async ({ page }, info) => {
    test.setTimeout(150_000);
    const errors = watchErrors(page);
    const { tenant, owner } = await createStore("balcao");
    const operator = await addMember(tenant, "OPERATOR");
    const products = await seedCatalog(tenant, owner.userId);
    const saleId = await posSale(tenant, operator.userId, products);

    await login(page, owner.email);
    await page.goto(`/painel/pdv/vendas/${saleId}`);
    const profit = block(page);
    await expect(profit).toBeVisible();
    await expect(profit.getByTestId("sale-profit-headline")).toHaveText(reais("Nesta venda sobrou R$ 109,70"));

    // A conta aberta, em centavos exatos: itens, receita líquida, custo (só o livro), taxas (2% + R$ 0,50) e o resultado.
    const cents = async (key: string) => Number(await profit.getByTestId(`sale-profit-row-${key}`).locator("dd").getAttribute("data-cents"));
    expect(await cents("items")).toBe(14000);
    expect(await cents("net_revenue")).toBe(14000);
    expect(await cents("cost")).toBe(2700);
    expect(await cents("fees")).toBe(330);
    expect(await cents("profit")).toBe(10970);
    await expect(profit.getByTestId("sale-profit-row-discount")).toHaveCount(0);

    // Custo que falta: o aviso, o item certo e o atalho para o produto.
    const missing = profit.getByTestId("sale-profit-missing");
    await expect(missing).toContainText("Falta o custo de 1 item");
    await expect(missing.getByTestId("sale-profit-missing-item")).toHaveCount(1);
    await expect(missing.getByTestId("sale-profit-missing-item")).toContainText("Garrafa Sintética");
    await expect(missing.getByTestId("sale-profit-missing-item")).toContainText("2 un.");
    await expect(missing.getByTestId("sale-profit-product-link")).toHaveAttribute("href", `/painel/produtos/${products.bottle}/editar`);
    await visual(page, info, "lucro-balcao-custo-faltando");

    // O recibo do cliente (o que se imprime) não tem custo nem lucro, e o bloco não está dentro dele nem sai na impressão.
    const receipt = page.getByRole("main").getByRole("article");
    await expect(receipt).toBeVisible();
    await expect(receipt).not.toContainText(/sobrou|custo|lucro|taxas/i);
    await expect(receipt.getByTestId("sale-profit")).toHaveCount(0);
    await page.emulateMedia({ media: "print" });
    await expect(profit).toBeHidden();
    await page.emulateMedia({ media: "screen" });
    await expect(profit).toBeVisible();

    // Informar o custo ali mesmo: o lucro se completa (2 × R$ 18,00 = R$ 36,00 → sobra 14.000 − 6.300 − 330 = R$ 73,70).
    const input = missing.getByTestId(/sale-profit-cost-.*-input/);
    await hydrated(input);
    await input.fill("18,00");
    await missing.getByTestId(/sale-profit-cost-.*-save/).click();
    await expect(profit.getByTestId("sale-profit-headline")).toHaveText(reais("Nesta venda sobrou R$ 73,70"));
    await expect(profit.getByTestId("sale-profit-missing")).toHaveCount(0);
    expect(await cents("cost")).toBe(6300);
    expect(await cents("profit")).toBe(7370);
    await visual(page, info, "lucro-balcao-completo");
    expect(errors.filter((e) => !/favicon/i.test(e))).toEqual([]);
  });

  test("pedido do site: antes do pagamento diz quando o lucro aparece; depois do pagamento mostra a conta, sem regra de taxa avisada", async ({ page }, info) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("pedido");
    const products = await seedCatalog(tenant, owner.userId);
    const orderId = await siteOrder(tenant, products.book);

    await login(page, owner.email);
    await page.goto(`/painel/pedidos/${orderId}`);
    await expect(block(page).getByTestId("sale-profit-pending")).toHaveText("O lucro aparece quando o pagamento for confirmado.");
    await expect(block(page).getByTestId("sale-profit-headline")).toHaveCount(0);

    await query("select public.confirm_external_payment($1, $2, 'Pix recebido (teste sintético)')", [tenant, orderId], owner.userId);
    await page.reload();
    const profit = block(page);
    await expect(profit.getByTestId("sale-profit-headline")).toHaveText(reais("Nesta venda sobrou R$ 66,00"));
    // 2 livros: R$ 120,00 de receita, R$ 54,00 de custo; o site não tem regra de taxas, e a tela avisa.
    expect(Number(await profit.getByTestId("sale-profit-row-profit").locator("dd").getAttribute("data-cents"))).toBe(6600);
    await expect(profit.getByTestId("sale-profit-no-rule")).toContainText("Sem regra de taxa para este canal");
    await expect(profit.getByTestId("sale-profit-rule-link")).toHaveAttribute("href", "/painel/financeiro/margem");
    await expect(profit.getByTestId("sale-profit-missing")).toHaveCount(0);
    // O bloco vem logo depois dos itens do pedido, antes dos dados do cliente.
    const sections = await page.getByRole("main").locator("section").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid") ?? e.querySelector("h2")?.textContent ?? ""));
    const itemsAt = sections.indexOf("Itens do pedido");
    expect(itemsAt).toBeGreaterThanOrEqual(0);
    expect(sections.indexOf("sale-profit")).toBe(itemsAt + 1);
    expect(sections.indexOf("Cliente e entrega")).toBe(itemsAt + 2);
    await visual(page, info, "lucro-pedido-site");
  });

  test("pedido de marketplace: mostra a conta com comissão, taxa fixa e frete, e bate com a Margem (JON-273)", async ({ page }, info) => {
    test.setTimeout(150_000);
    const errors = watchErrors(page);
    const { tenant, owner } = await createStore("canal");
    const products = await seedCatalog(tenant, owner.userId);
    const orderId = await channelOrder(tenant, owner.userId, products.book);

    await login(page, owner.email);
    await page.goto(`/painel/canais/pedidos/${orderId}`);
    const profit = block(page);
    await expect(profit.getByTestId("sale-profit-headline")).toHaveText(reais("Nesta venda sobrou R$ 38,20"));
    await expect(profit).toContainText("Mercado Livre");
    const cents = async (key: string) => Number(await profit.getByTestId(`sale-profit-row-${key}`).locator("dd").getAttribute("data-cents"));
    expect(await cents("items")).toBe(12000);
    expect(await cents("cost")).toBe(5400);
    expect(await cents("fees")).toBe(2180);
    expect(await cents("shipping_cost")).toBe(600);
    expect(await cents("profit")).toBe(3820);
    await expect(profit.getByTestId("sale-profit-no-rule")).toHaveCount(0);
    // O bloco vem antes do estoque local, no alto da tela.
    const sections = await page.getByRole("main").locator("section").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid") ?? e.querySelector("h2")?.textContent ?? ""));
    expect(sections.indexOf("sale-profit")).toBe(0);
    await visual(page, info, "lucro-pedido-marketplace");

    // O mesmo número aparece na tela de Margem (linha deste pedido), da mesma conta.
    await page.goto("/painel/financeiro/margem");
    await expect(page.getByRole("main")).toContainText(/R\$\s38,20/);
    expect(errors.filter((e) => !/favicon/i.test(e))).toEqual([]);
  });

  test("pedido de marketplace vendido antes de existir regra: avisa 'sem regra', leva à Margem e não mostra taxa zerada (JON-273)", async ({ page }, info) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("canal-sem-regra");
    const products = await seedCatalog(tenant, owner.userId);
    // Vendido há 3 dias; a regra só passa a valer agora (regra vigente na data da venda: nenhuma).
    const orderId = await channelOrder(tenant, owner.userId, products.book, { daysAgo: 3 });

    await login(page, owner.email);
    await page.goto(`/painel/canais/pedidos/${orderId}`);
    const profit = block(page);
    // 12.000 − 5.400 de custo, sem nenhuma taxa: R$ 66,00, mas o aviso diz que o lucro real é menor.
    await expect(profit.getByTestId("sale-profit-headline")).toHaveText(reais("Nesta venda sobrou R$ 66,00"));
    await expect(profit.getByTestId("sale-profit-no-rule")).toContainText("Sem regra de taxa para este canal");
    await expect(profit.getByTestId("sale-profit-no-rule")).toContainText("Mercado Livre");
    await expect(profit.getByTestId("sale-profit-row-fees")).toHaveCount(0);
    await expect(profit).not.toContainText(/taxas?[^.]*R\$\s0,00/i);
    await visual(page, info, "lucro-pedido-marketplace-sem-regra");
    // Acessibilidade (axe, WCAG 2 A e AA) do bloco com o aviso de regra, em tema escuro e claro.
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      // Recarrega com o tema já trocado: medir no meio da transição de cor daria contraste intermediário.
      await page.reload();
      await expect(block(page).getByTestId("sale-profit-headline")).toBeVisible();
      const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(result.violations.map((v) => `${scheme}: ${v.id} ${v.nodes.map((n) => `${n.target.join(" ")} :: ${n.any[0]?.message ?? ""}`).join(" | ")}`), `axe ${scheme}`).toEqual([]);
    }
    await profit.getByTestId("sale-profit-rule-link").click();
    await expect(page).toHaveURL(/\/painel\/financeiro\/margem$/);
  });

  test("pedido de marketplace ainda não pago: diz quando o lucro aparece, sem valor (JON-273)", async ({ page }, info) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("canal-pendente");
    const products = await seedCatalog(tenant, owner.userId);
    const orderId = await channelOrder(tenant, owner.userId, products.book, { status: "PENDING" });

    await login(page, owner.email);
    await page.goto(`/painel/canais/pedidos/${orderId}`);
    await expect(block(page).getByTestId("sale-profit-pending")).toHaveText("O lucro aparece quando o canal confirmar o pedido como pago.");
    await expect(block(page).getByTestId("sale-profit-headline")).toHaveCount(0);
    await visual(page, info, "lucro-pedido-marketplace-pendente");
  });

  test("pedido de marketplace: o caixa não vê o pedido nem o lucro no HTML, e outra loja não abre (JON-273)", async ({ page, browser }) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("canal-perm");
    const operator = await addMember(tenant, "OPERATOR");
    const products = await seedCatalog(tenant, owner.userId);
    const orderId = await channelOrder(tenant, owner.userId, products.book);

    await login(page, operator.email);
    const response = await page.goto(`/painel/canais/pedidos/${orderId}`);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("main").getByText("Sem permissão")).toBeVisible();
    await expect(block(page)).toHaveCount(0);
    const html = await page.content();
    for (const secret of ["Nesta venda sobrou", "sale-profit", "data-cents", "38,20", "Mercado Livre ML-E2E"]) expect(html, secret).not.toContain(secret);

    const other = await createStore("canal-outra");
    const otherContext = await browser.newContext();
    const otherPage = await otherContext.newPage();
    await login(otherPage, other.owner.email);
    const otherResponse = await otherPage.goto(`/painel/canais/pedidos/${orderId}`);
    expect(otherResponse?.status()).toBe(404);
    await expect(block(otherPage)).toHaveCount(0);
    await otherContext.close();
  });

  test("permissão: o caixa não vê o bloco nem a conta no HTML, e outra loja não abre o pedido", async ({ page, browser }) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("perm");
    const operator = await addMember(tenant, "OPERATOR");
    const products = await seedCatalog(tenant, owner.userId);
    const saleId = await posSale(tenant, operator.userId, products);
    const orderId = await siteOrder(tenant, products.book);
    await query("select public.confirm_external_payment($1, $2, 'Pix recebido (teste sintético)')", [tenant, orderId], owner.userId);

    // O caixa abre o comprovante e o pedido normalmente, mas sem custo nem lucro.
    await login(page, operator.email);
    for (const path of [`/painel/pdv/vendas/${saleId}`, `/painel/pedidos/${orderId}`]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      await expect(page.getByRole("main").getByRole("heading", { level: 1 }).or(page.getByRole("main").getByRole("article")).first()).toBeVisible();
      await expect(block(page)).toHaveCount(0);
      const html = await page.content();
      expect(html).not.toContain("sale-profit");
      expect(html).not.toMatch(/Nesta venda sobrou|Custo dos itens|Falta o custo/);
    }

    // Outra loja: dono de outra loja não abre o pedido nem o comprovante desta.
    const stranger = await createStore("estranha");
    const context = await browser.newContext();
    const other = await context.newPage();
    await login(other, stranger.owner.email);
    for (const path of [`/painel/pedidos/${orderId}`, `/painel/pdv/vendas/${saleId}`]) {
      await other.goto(path);
      await expect(other.getByRole("main").getByText("Não encontrado", { exact: true })).toBeVisible();
      await expect(other.getByText(/Nesta venda sobrou|Custo dos itens/)).toHaveCount(0);
      expect(await other.content(), path).not.toContain("sale-profit");
    }
    await context.close();
  });

  test("falha de leitura: diz que não deu para calcular, nunca mostra valor, e se recupera com 'Tentar de novo'", async ({ page }) => {
    test.setTimeout(150_000);
    const { tenant, owner } = await createStore("falha");
    const operator = await addMember(tenant, "OPERATOR");
    const products = await seedCatalog(tenant, owner.userId);
    const saleId = await posSale(tenant, operator.userId, products);

    await login(page, owner.email);
    await page.goto(`/painel/pdv/vendas/${saleId}`);
    await expect(block(page).getByTestId("sale-profit-headline")).toBeVisible();
    // Falha de leitura SÓ DESTA loja, sem tocar em objeto global do banco (JON-270, parte B): o preço de cada linha desta
    // venda vira o maior bigint, e a soma que o `margin_order` faz estoura ("bigint out of range"). Outras lojas e testes
    // não veem nada, e não há DDL, então não há cache de esquema do PostgREST para esperar.
    const marginOf = "(select id from public.sale_margins where tenant_id = $1 and source_type = 'pos_sale' and source_id = $2)";
    const original = (await query(`select id, unit_price_cents::text as price from public.sale_margin_lines where margin_id = ${marginOf}`, [tenant, saleId])).rows as Array<{ id: string; price: string }>;
    expect(original.length).toBeGreaterThanOrEqual(2);
    await query(`update public.sale_margin_lines set unit_price_cents = 9223372036854775807 where margin_id = ${marginOf}`, [tenant, saleId]);
    try {
      await page.reload();
      const profit = block(page);
      await expect(profit.getByTestId("sale-profit-error")).toHaveText("Não consegui calcular o lucro desta venda agora.");
      await expect(profit.getByTestId("sale-profit-headline")).toHaveCount(0);
      await expect(profit.getByText(/R\$/)).toHaveCount(0);
      // O comprovante do cliente segue intacto.
      await expect(page.getByRole("main").getByTestId("receipt-total")).toContainText("140,00");
      for (const line of original) await query("update public.sale_margin_lines set unit_price_cents = $2::bigint where id = $1", [line.id, line.price]);
      await profit.getByRole("link", { name: "Tentar de novo" }).click();
      await expect(block(page).getByTestId("sale-profit-headline")).toHaveText(reais("Nesta venda sobrou R$ 109,70"));
    } finally {
      for (const line of original) await query("update public.sale_margin_lines set unit_price_cents = $2::bigint where id = $1", [line.id, line.price]);
    }
  });
});
