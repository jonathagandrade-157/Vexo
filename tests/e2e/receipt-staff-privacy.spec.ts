import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";

import { login, query, unique, visual } from "./local-commerce";

/**
 * JON-267 — o comprovante do balcão é impresso e entregue ao cliente: nunca mostra o e-mail da
 * equipe. O PDV grava o e-mail como "nome" quando o perfil não tem nome completo; a leitura troca
 * isso por "equipe da loja", e com nome completo mostra só o primeiro nome. Dentro do painel (fora do
 * comprovante) a equipe continua vendo o que já via. Supabase local descartável, dados sintéticos.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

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

async function createStoreWithOperator(operatorFullName: string | null) {
  const owner = await createAccount("recibo-dono");
  const tenant = (
    await query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
       values ('Loja Exemplo Sintética', $1, $2, 'active', now(), 'whatsapp', '11999999999') returning id`,
      [`recibo-${unique()}`, owner.userId],
    )
  ).rows[0].id as string;
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenant, owner.userId]);
  await query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenant]);
  const operator = await createAccount("caixa");
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OPERATOR'", [tenant, operator.userId]);
  await query("update public.profiles set full_name = $2 where id = $1", [operator.userId, operatorFullName]);
  const product = (await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Livro Sintético', $2, 60, 'active') returning id", [tenant, "livro-" + unique()])).rows[0].id as string;
  await query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, 20)", [tenant, product]);
  const session = (await query("select public.pos_open_cash_session($1, 0) as id", [tenant], operator.userId)).rows[0].id as string;
  const sale = (
    await query("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, 60) as r", [tenant, session, randomUUID(), JSON.stringify([{ product_id: product, quantity: 1 }])], operator.userId)
  ).rows[0].r as { saleId: string };
  return { owner, operator, saleId: sale.saleId };
}

const receipt = (page: import("@playwright/test").Page) => page.getByRole("main").getByRole("article", { name: /Comprovante da venda/ });

test.describe("comprovante do balcão sem e-mail da equipe", () => {
  test("perfil sem nome: o banco guardou o e-mail, o comprovante mostra 'equipe da loja', em tela e na impressão", async ({ page }, info) => {
    const { owner, operator, saleId } = await createStoreWithOperator(null);
    const stored = (await query("select operator_name from public.pos_sales where id = $1", [saleId])).rows[0].operator_name as string;
    expect(stored, "o PDV gravou o e-mail como nome (é o que o teste precisa cobrir)").toBe(operator.email);

    await login(page, owner.email);
    await page.goto(`/painel/pdv/vendas/${saleId}`);
    await expect(receipt(page)).toBeVisible();
    await expect(page.getByTestId("receipt-operator")).toHaveText("Atendimento: equipe da loja");

    const html = (await receipt(page).evaluate((node) => node.outerHTML)) + (await receipt(page).innerText());
    expect(html).not.toContain("@");
    expect(html).not.toContain(operator.email);
    await receipt(page).evaluate((node) => node.scrollIntoView({ block: "start" }));
    await visual(page, info, "recibo-sem-nome");

    await page.emulateMedia({ media: "print" });
    await expect(receipt(page)).toBeVisible();
    expect((await receipt(page).evaluate((node) => node.outerHTML)) + (await receipt(page).innerText())).not.toContain("@");
    await page.emulateMedia({ media: "screen" });
  });

  test("perfil com nome completo: só o primeiro nome, sem sobrenome nem e-mail", async ({ page }, info) => {
    const { owner, operator, saleId } = await createStoreWithOperator("Maria Souza");
    await login(page, owner.email);
    await page.goto(`/painel/pdv/vendas/${saleId}`);
    await expect(page.getByTestId("receipt-operator")).toHaveText("Atendimento: Maria");
    const text = (await receipt(page).evaluate((node) => node.outerHTML)) + (await receipt(page).innerText());
    expect(text).not.toContain("@");
    expect(text).not.toContain("Souza");
    expect(text).not.toContain(operator.email);
    await receipt(page).evaluate((node) => node.scrollIntoView({ block: "start" }));
    await visual(page, info, "recibo-com-nome");
    await page.emulateMedia({ media: "print" });
    expect(await receipt(page).innerText()).not.toMatch(/@|Souza/);
    await page.emulateMedia({ media: "screen" });
  });
});
