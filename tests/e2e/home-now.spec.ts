import { expect, test } from "@playwright/test";

import { hydrated, login, query, unique, watchErrors } from "./local-commerce";

/**
 * JON-247 — "O que fazer agora" no início do painel, com Supabase local
 * descartável e dados sintéticos.
 * - Loja nova: os 4 primeiros passos, uma ação principal visível sem rolar; cada
 *   passo cumprido some; a primeira venda vira recibo e a segunda o tira.
 * - Loja operando: as divergências de saldo dos três canais numa fila só, em
 *   ordem de urgência, com a ação na linha; voltar do detalhe mantém filtro e
 *   posição; decisão com número que mudou (40001) é recusada; envio falho mostra
 *   o motivo; quem só vê não tem botão; quem não vê não tem o bloco; leitura que
 *   falha diz o que fazer e se recupera; a fila de uma loja não lê a de outra.
 *
 * Locators estritos buscam dentro do <main>: no streaming o Suspense da Home manda o conteúdo numa cópia oculta (<div hidden id="S:n">) que por um instante duplica o testid (JON-256).
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const roleEmails = () => JSON.parse(process.env.E2E_ROLE_EMAILS ?? "{}") as Record<string, string>;
const apiUrl = () => process.env.NEXT_PUBLIC_SUPABASE_URL!;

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

/** Loja nova de verdade: conta e loja criadas agora, sem produto, sem pedido, sem canal. */
async function createFreshStore() {
  const { email, userId } = await createAccount("loja-nova");
  const tenant = (
    await query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
       values ('Loja Nova Teste', $1, $2, 'active', now(), 'whatsapp', '11999999999') returning id`,
      [`nova-${unique()}`, userId],
    )
  ).rows[0].id as string;
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenant, userId]);
  await query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenant]);
  await query("update public.shipping_settings set enabled = false where tenant_id = $1", [tenant]);
  return { email, tenant, userId };
}

async function addProduct(tenant: string, name: string, opts: { status?: "active" | "inactive"; stock?: number } = {}) {
  const id = (await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, 59.9, $4) returning id", [tenant, name, "p-" + unique(), opts.status ?? "active"])).rows[0].id as string;
  await query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, $3)", [tenant, id, opts.stock ?? 10]);
  return id;
}

/** Colaborador novo, só desta loja (as contas de função da suíte pertencem à loja principal). */
async function addMember(tenant: string, role: string) {
  const { email, userId } = await createAccount(role.toLowerCase());
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = $3", [tenant, userId, role]);
  return email;
}

async function addOrder(tenant: string) {
  const address = { zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };
  await query(
    `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
     values ($1, $2, 'Cliente sintético', 'cliente-' || $3 || '@example.test', '11912345678', $4, 59.9, 59.9)`,
    [tenant, "PED-NOW-" + unique().toUpperCase(), unique(), address],
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Loja nova: primeiros passos
// ---------------------------------------------------------------------------------------------------------------
test.describe("loja nova: primeiros passos", () => {
  test("mostra os 4 passos, uma ação principal sem rolar, cada passo cumprido some e a primeira venda vira recibo", async ({ page }, info) => {
    const errors = watchErrors(page);
    const store = await createFreshStore();
    await login(page, store.email);

    // Os quatro passos; só o primeiro tem botão.
    await expect(page.getByRole("heading", { name: "O que fazer agora", exact: true })).toBeVisible();
    await expect(page.getByRole("main").getByTestId("first-steps-count")).toHaveText("Primeiros passos · 0 de 4");
    await expect(page.getByRole("main").getByTestId("first-steps-next")).toHaveAttribute("data-step", "product");
    await expect(page.getByRole("main").getByTestId("first-steps-later").locator("li")).toHaveText([/Dizer quantas unidades/, /Colocar a loja no ar/, /Fazer a primeira venda/]);
    await expect(page.getByRole("main").getByTestId("first-steps").getByRole("link")).toHaveCount(1);
    // Sem os cinco "R$ 0,00" e sem a linha do teste grátis.
    await expect(page.getByRole("main").getByTestId("first-steps")).toBeVisible();
    await expect(page.getByRole("main").getByText("R$ 0,00")).toHaveCount(0);
    await expect(page.getByRole("main").getByTestId("trial-days")).toHaveCount(0);

    // A ação principal está dentro da primeira tela, sem rolar (vale nos três perfis, inclusive 360 px).
    const action = page.getByRole("main").getByTestId("first-steps-action");
    await expect(action).toHaveText("Cadastrar produto");
    const box = (await action.boundingBox())!;
    expect(box.y + box.height, "botão principal visível sem rolar").toBeLessThanOrEqual(page.viewportSize()!.height);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await expect(action).toHaveAttribute("href", "/painel/produtos/novo");
    await info.attach("primeiros-passos", { body: await page.screenshot(), contentType: "image/png" });

    // Cadastra um produto (rascunho): o passo some e o estoque vira o próximo.
    const productId = await addProduct(store.tenant, "Camiseta de teste", { status: "inactive", stock: 0 });
    await page.reload();
    await expect(page.getByRole("main").getByTestId("first-steps-count")).toHaveText("Primeiros passos · 1 de 4");
    await expect(page.getByRole("main").getByTestId("first-steps-next")).toHaveAttribute("data-step", "stock");
    await expect(page.getByRole("main").getByTestId("first-steps").locator('[data-step="product"]')).toHaveCount(0);

    // Estoque e produto ativo: falta só vender.
    await query("update public.product_inventory set stock_quantity = 5 where product_id = $1", [productId]);
    await query("update public.products set status = 'active' where id = $1", [productId]);
    await page.reload();
    await expect(page.getByRole("main").getByTestId("first-steps-count")).toHaveText("Primeiros passos · 3 de 4");
    await expect(page.getByRole("main").getByTestId("first-steps-next")).toHaveAttribute("data-step", "sale");
    await expect(page.getByRole("main").getByTestId("first-steps-copy")).toBeVisible();
    await expect(page.getByRole("main").getByTestId("first-steps-later")).toHaveCount(0);

    // A primeira venda: a lista vira o recibo, na mesma tela (o painel atualiza sozinho ou ao recarregar).
    await addOrder(store.tenant);
    await page.reload();
    await expect(page.getByRole("main").getByTestId("first-steps")).toHaveAttribute("data-mode", "receipt");
    await expect(page.getByRole("main").getByTestId("first-steps-receipt-title")).toHaveText("Sua primeira venda saiu. A loja está funcionando.");
    await expect(page.getByRole("main").getByTestId("first-steps").locator("li")).toHaveCount(4);
    await expect(page.getByRole("main").getByTestId("first-steps-action")).toHaveCount(0);
    await info.attach("recibo", { body: await page.screenshot(), contentType: "image/png" });

    // A segunda venda tira o recibo: loja que já vende não vê a fila.
    await addOrder(store.tenant);
    await page.reload();
    await expect(page.getByRole("main").getByTestId("first-steps")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Loja operando: divergências de saldo de todos os canais
// ---------------------------------------------------------------------------------------------------------------
type Channel = "mercadolivre" | "shopee" | "tiktokshop";
interface Seeded { connectionId: string; account: string; channel: Channel; lines: Record<string, { productId: string; item: string }> }

async function seedChannel(tenant: string, owner: string, channel: Channel, lines: Array<{ name: string; vexo: number; channelQty: number; publish?: { status: "failed" | "blocked"; error: string }; readHoursAgo?: number }>): Promise<Seeded> {
  const account = `NOW-${channel}-${unique()}`;
  const connectionId = (await query("select public.sales_channel_connect($1, $2, $3, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id", [tenant, channel, account])).rows[0].id as string;
  const seeded: Seeded = { connectionId, account, channel, lines: {} };
  for (const l of lines) {
    const productId = await addProduct(tenant, l.name, { stock: l.vexo });
    const item = `ITEM-${unique()}`;
    await query("select public.sales_channel_upsert_listings($1, $2::jsonb)", [connectionId, JSON.stringify([{ external_item_id: item, external_variation_id: "", title: l.name, item_status: "active", channel_stock: l.channelQty }])]);
    await query("update public.sales_channel_listings set last_seen_at = now() - make_interval(hours => $2) where connection_id = $1 and external_item_id = $3", [connectionId, l.readHoursAgo ?? 1, item]);
    await query(
      "insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, external_variation_id, product_id, variant_id, confirmed_by) values ($1, $2, $3, $4, '', $5, null, $6)",
      [tenant, channel, account, item, productId, owner],
    );
    if (l.publish) {
      await query(
        "insert into public.sales_channel_stock_publications (tenant_id, connection_id, channel, external_item_id, external_variation_id, product_id, desired_quantity, status, last_error_code) values ($1, $2, $3, $4, '', $5, $6, $7, $8)",
        [tenant, connectionId, channel, item, productId, l.vexo, l.publish.status, l.publish.error],
      );
    }
    seeded.lines[l.name] = { productId, item };
  }
  return seeded;
}

const names = {
  ml: ["NOW Mochila", "NOW Caneca"],
  sp: ["NOW Boné", "NOW Garrafa"],
  tt: ["NOW Camiseta"],
};

test.describe("loja operando: saldo dos canais na tela inicial", () => {
  /** Cada teste cria a própria loja: o canal é único por loja e outras specs já usam a da suíte. */
  async function seedThree() {
    const store = await createFreshStore();
    const { tenant, userId: owner } = store;
    const manager = await addMember(tenant, "MANAGER");
    const support = await addMember(tenant, "SUPPORT");
    const ml = await seedChannel(tenant, owner, "mercadolivre", [
      { name: names.ml[0]!, vexo: 7, channelQty: 0, readHoursAgo: 3 }, // canal com menos: vende menos
      { name: names.ml[1]!, vexo: 10, channelQty: 12, readHoursAgo: 2 }, // canal com mais (diferença 2)
    ]);
    const sp = await seedChannel(tenant, owner, "shopee", [
      { name: names.sp[0]!, vexo: 12, channelQty: 99, readHoursAgo: 1 }, // canal com mais (diferença 87)
      { name: names.sp[1]!, vexo: 4, channelQty: 4, publish: { status: "failed", error: "rate_limited" }, readHoursAgo: 48 }, // envio falho
    ]);
    const tt = await seedChannel(tenant, owner, "tiktokshop", [{ name: names.tt[0]!, vexo: 9, channelQty: 11, readHoursAgo: 1 }]);
    return { tenant, owner, email: store.email, manager, support, ml, sp, tt };
  }

  test("as divergências dos três canais em uma fila só, por urgência, com tudo na linha e a ação nela", async ({ page }, info) => {
    const errors = watchErrors(page);
    const { email } = await seedThree();
    await login(page, email);

    const queue = page.getByRole("main").getByTestId("home-stock-queue");
    await expect(queue).toBeVisible();
    await expect(queue.getByRole("heading", { name: /Saldo diferente entre canais/ })).toContainText("(5)");
    // Ordem: canal com mais (maior diferença primeiro), envio parado, canal com menos.
    const order = queue.getByTestId("home-stock-line");
    await expect(order).toHaveCount(5);
    await expect(order.nth(0)).toContainText("NOW Boné");
    await expect(order.nth(1)).toContainText("NOW Camiseta");
    await expect(order.nth(2)).toContainText("NOW Caneca");
    await expect(order.nth(3)).toContainText("NOW Garrafa");
    await expect(order.nth(4)).toContainText("NOW Mochila");
    expect(await order.evaluateAll((els) => els.map((e) => e.getAttribute("data-tier")))).toEqual(["0", "0", "0", "1", "2"]);

    // Cada linha: produto, canal, saldo Only Seller, número do canal e última leitura.
    const bone = order.nth(0);
    await expect(bone).toContainText("Shopee");
    await expect(bone.getByTestId("home-stock-vexo")).toHaveText("12");
    await expect(bone.getByTestId("home-stock-channel")).toHaveText("99");
    await expect(bone).toContainText("O Shopee mostra 99 e você tem 12: pode vender o que não tem.");
    await expect(bone).toContainText("Última leitura");
    await expect(bone.getByRole("button", { name: "Reenviar saldo da Only Seller" })).toBeVisible();
    await expect(bone.getByRole("button", { name: "Usar 99" })).toBeVisible();
    // Envio falho mostra o motivo, em texto que o lojista entende.
    const garrafa = order.nth(3);
    await expect(garrafa).toContainText("O envio do saldo 4 para o Shopee falhou.");
    await expect(garrafa.getByTestId("home-stock-failure")).toBeVisible();
    await info.attach("fila-de-saldo", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    expect(errors).toEqual([]);
  });

  test("Usar o número do canal: o saldo muda, a decisão fica registrada e a linha sai da fila; Reenviar registra a decisão sem mexer no saldo", async ({ page }) => {
    const { ml, sp, email } = await seedThree();
    await login(page, email);
    const queue = page.getByRole("main").getByTestId("home-stock-queue");

    // Reenviar o saldo da Only Seller (Mochila: o canal mostra 0, a loja tem 7).
    const mochila = queue.getByTestId("home-stock-line").filter({ hasText: "NOW Mochila" });
    await mochila.getByRole("button", { name: "Reenviar saldo da Only Seller" }).click();
    const dialog = page.getByRole("dialog");
    await hydrated(dialog.getByRole("button", { name: "Reenviar", exact: true }));
    await dialog.getByRole("button", { name: "Reenviar", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await query("select count(*)::int as n from public.sales_channel_stock_decisions where product_id = $1 and decision = 'use_vexo'", [ml.lines["NOW Mochila"]!.productId])).rows[0].n).toBe(1);
    expect((await query("select stock_quantity from public.product_inventory where product_id = $1", [ml.lines["NOW Mochila"]!.productId])).rows[0].stock_quantity, "reenviar não muda o saldo").toBe(7);

    // Usar o número do canal (Boné: a loja tinha 12, o Shopee mostra 99).
    const bone = queue.getByTestId("home-stock-line").filter({ hasText: "NOW Boné" });
    await bone.getByRole("button", { name: "Usar 99" }).click();
    const confirm = page.getByRole("dialog").filter({ hasText: "O saldo da Only Seller passa de 12 para 99" });
    await confirm.getByRole("button", { name: "Usar número do canal" }).click();
    await expect(confirm).toBeHidden();
    await expect.poll(async () => (await query("select stock_quantity from public.product_inventory where product_id = $1", [sp.lines["NOW Boné"]!.productId])).rows[0].stock_quantity).toBe(99);
    const decision = (await query("select decision, vexo_quantity_before, vexo_quantity_after, channel_quantity, decided_by from public.sales_channel_stock_decisions where product_id = $1", [sp.lines["NOW Boné"]!.productId])).rows;
    expect(decision).toHaveLength(1);
    expect(decision[0]).toMatchObject({ decision: "use_channel", vexo_quantity_before: 12, vexo_quantity_after: 99, channel_quantity: 99 });
    expect(decision[0].decided_by).toBeTruthy();
    await expect(queue.getByTestId("home-stock-line").filter({ hasText: "NOW Boné" })).toHaveCount(0);
  });

  test("falha: o número do canal mudou depois que a tela abriu (40001): a decisão é recusada, o saldo não muda e dá para tentar de novo", async ({ page }) => {
    const { sp, email } = await seedThree();
    await login(page, email);
    const bone = page.getByRole("main").getByTestId("home-stock-line").filter({ hasText: "NOW Boné" });
    await bone.getByRole("button", { name: "Usar 99" }).click();
    // Enquanto a tela está aberta, o saldo da loja muda (uma venda, por exemplo).
    await query("update public.product_inventory set stock_quantity = 11 where product_id = $1", [sp.lines["NOW Boné"]!.productId]);
    const dialog = page.getByRole("dialog").filter({ hasText: "O saldo da Only Seller passa de 12 para 99" });
    await dialog.getByRole("button", { name: "Usar número do canal" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Os números mudaram desde que a tela foi aberta. Recarregue e confira de novo.");
    expect((await query("select stock_quantity from public.product_inventory where product_id = $1", [sp.lines["NOW Boné"]!.productId])).rows[0].stock_quantity, "decisão recusada não muda o saldo").toBe(11);
    expect((await query("select count(*)::int as n from public.sales_channel_stock_decisions where product_id = $1", [sp.lines["NOW Boné"]!.productId])).rows[0].n).toBe(0);
    // Recarrega, confere o número novo e decide.
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await page.reload();
    const again = page.getByRole("main").getByTestId("home-stock-line").filter({ hasText: "NOW Boné" });
    await expect(again.getByTestId("home-stock-vexo")).toHaveText("11");
    await again.getByRole("button", { name: "Usar 99" }).click();
    const retry = page.getByRole("dialog").filter({ hasText: "O saldo da Only Seller passa de 11 para 99" });
    await retry.getByRole("button", { name: "Usar número do canal" }).click();
    await expect.poll(async () => (await query("select stock_quantity from public.product_inventory where product_id = $1", [sp.lines["NOW Boné"]!.productId])).rows[0].stock_quantity).toBe(99);
  });

  test("filtro por canal na URL; abrir o detalhe e voltar mantém o filtro e a posição", async ({ page }) => {
    const { email } = await seedThree();
    await login(page, email);
    await page.getByRole("main").getByTestId("home-stock-filter-shopee").click();
    await expect(page).toHaveURL(/\/painel\?canal=shopee$/);
    await expect(page.getByRole("main").getByTestId("home-stock-line")).toHaveCount(2);
    await expect(page.getByRole("main").getByTestId("home-stock-filter-shopee")).toHaveAttribute("aria-current", "true");
    expect(await page.getByRole("main").getByTestId("home-stock-line").evaluateAll((els) => els.map((e) => e.getAttribute("data-channel")))).toEqual(["shopee", "shopee"]);

    // Rola até a segunda linha, abre o detalhe do canal e volta.
    await page.getByRole("main").getByTestId("home-stock-line").nth(1).scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => Math.round(window.scrollY));
    await page.getByRole("main").getByTestId("home-stock-detail").nth(1).click();
    await expect(page).toHaveURL(/\/painel\/canais#estoque-shopee$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/painel\?canal=shopee$/);
    await expect(page.getByRole("main").getByTestId("home-stock-filter-shopee")).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("main").getByTestId("home-stock-line")).toHaveCount(2);
    await expect.poll(async () => Math.abs((await page.evaluate(() => Math.round(window.scrollY))) - before), { message: "posição restaurada" }).toBeLessThanOrEqual(40);

    // "Todos" volta a mostrar as cinco.
    await page.getByRole("main").getByTestId("home-stock-filter-todos").click();
    await expect(page.getByRole("main").getByTestId("home-stock-line")).toHaveCount(5);
  });

  test("função que só vê (gerente) lê a linha sem nenhuma ação; função sem acesso aos canais não vê o bloco", async ({ page, browser }) => {
    const store = await seedThree();
    await login(page, store.manager);
    await expect(page.getByRole("main").getByTestId("home-stock-queue")).toBeVisible();
    await expect(page.getByRole("main").getByTestId("home-stock-line")).toHaveCount(5);
    await expect(page.getByRole("main").getByTestId("stock-divergence-actions")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Reenviar|Usar \d+/ })).toHaveCount(0);
    await expect(page.getByRole("main").getByTestId("home-stock-readonly")).toBeVisible();

    const context = await browser.newContext();
    const other = await context.newPage();
    await login(other, store.support);
    await expect(other.getByRole("main").getByTestId("home-stock-queue")).toHaveCount(0);
    await expect(other.getByRole("main").getByTestId("home-stock-error")).toHaveCount(0);
    await expect(other.getByRole("main").getByText("NOW Boné")).toHaveCount(0);
    await context.close();
  });

  test("a fila de uma loja não lê dados de outra: a outra loja não vê as linhas desta", async ({ browser }) => {
    await seedThree();
    const context = await browser.newContext();
    const page = await context.newPage();
    await login(page, roleEmails().OTHER_OWNER);
    await expect(page.getByRole("heading", { name: "O que fazer agora", exact: true })).toBeVisible();
    await expect(page.getByRole("main").getByTestId("home-stock-queue")).toHaveCount(0);
    for (const name of [...names.ml, ...names.sp, ...names.tt]) await expect(page.getByRole("main").getByText(name)).toHaveCount(0);
    await context.close();
  });

  test("leitura que falha: diz o que fazer, nunca 'nenhuma divergência', e se recupera com 'Tentar de novo'", async ({ page }) => {
    const { email } = await seedThree();
    await login(page, email);
    await expect(page.getByRole("main").getByTestId("home-stock-queue")).toBeVisible();
    await query("alter function public.sales_channel_stock_reconciliation(uuid, uuid, boolean) rename to sales_channel_stock_reconciliation_off");
    try {
      await page.reload();
      const error = page.getByRole("main").getByTestId("home-stock-error");
      await expect(error).toContainText("Não deu para conferir o saldo dos canais agora");
      await expect(error.getByRole("link", { name: "Conferir em Canais de venda" })).toHaveAttribute("href", "/painel/canais");
      await expect(page.getByRole("main").getByTestId("home-stock-queue")).toHaveCount(0);
      await expect(page.getByRole("main").getByText("Nenhuma divergência")).toHaveCount(0);
      await query("alter function public.sales_channel_stock_reconciliation_off(uuid, uuid, boolean) rename to sales_channel_stock_reconciliation");
      await hydrated(page.getByRole("main").getByTestId("home-stock-retry"));
      await page.getByRole("main").getByTestId("home-stock-retry").click();
      await expect(page.getByRole("main").getByTestId("home-stock-queue")).toBeVisible();
      await expect(page.getByRole("main").getByTestId("home-stock-line")).toHaveCount(5);
    } finally {
      await query(
        "do $$ begin if to_regprocedure('public.sales_channel_stock_reconciliation_off(uuid, uuid, boolean)') is not null then alter function public.sales_channel_stock_reconciliation_off(uuid, uuid, boolean) rename to sales_channel_stock_reconciliation; end if; end $$",
      );
    }
  });
});
