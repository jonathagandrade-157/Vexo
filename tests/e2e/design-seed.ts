import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";

import { query, unique } from "./local-commerce";

/**
 * Loja sintética para telas que precisam de dados de verdade (JON-265: capturas e axe): uma loja
 * nova com dono, produtos de situações diferentes e pedidos do site. Supabase local descartável.
 */
const apiUrl = () => process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ADDRESS = { zip: "01310100", street: "Av. Paulista", number: "1000", complement: null, neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };

export async function createAccount(prefix: string) {
  const email = `${prefix}-${unique()}@example.test`;
  const created = await fetch(`${apiUrl()}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: process.env.SUPABASE_SECRET_KEY!, authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY!}`, "content-type": "application/json" },
    body: JSON.stringify({ email, password: process.env.E2E_OWNER_PASSWORD, email_confirm: true }),
  });
  expect(created.ok, "criar a conta descartável").toBe(true);
  return { email, userId: ((await created.json()) as { id: string }).id };
}

async function siteOrder(tenant: string, productId: string, quantity: number, buyer: string) {
  const cartId = randomUUID();
  const ownerHash = randomUUID().replaceAll("-", "").padEnd(64, "0");
  await query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, tenant, ownerHash]);
  await query("insert into public.cart_items (cart_id, tenant_id, product_id, variant_id, quantity) values ($1, $2, $3, null, $4)", [cartId, tenant, productId, quantity]);
  await query(
    `select public.checkout_cart_secure($1::uuid, $2::uuid, $3::text, $4::text, $5::text, '+5511999999999', $6::jsonb, 'whatsapp', 'external', 'pix', null::numeric,
       'none', null::uuid, null::numeric, null::text, null::text, null::numeric, null::integer)`,
    [tenant, cartId, ownerHash, buyer, `${buyer.toLowerCase().replaceAll(" ", ".")}@example.test`, JSON.stringify(ADDRESS)],
  );
  return (await query("select id from public.orders where tenant_id = $1 order by created_at desc limit 1", [tenant])).rows[0].id as string;
}

export async function seedDesignStore() {
  const owner = await createAccount("design-dono");
  const tenant = (
    await query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
       values ('Loja Exemplo Sintética', $1, $2, 'active', now(), 'whatsapp', '11999999999') returning id`,
      [`design-${unique()}`, owner.userId],
    )
  ).rows[0].id as string;
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenant, owner.userId]);
  await query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenant]);
  await query("update public.shipping_settings set enabled = false where tenant_id = $1", [tenant]);

  const catalog = [
    { name: "Livro Sintético", price: 60, stock: 20, status: "active" },
    { name: "Garrafa Sintética", price: 40, stock: 3, status: "active" },
    { name: "Caderno Sintético", price: 25.9, stock: 0, status: "active" },
    { name: "Caneca Sintética", price: 32, stock: 12, status: "active" },
    { name: "Mochila Sintética", price: 189.9, stock: 6, status: "active" },
    { name: "Camiseta Sintética", price: 79.9, stock: 40, status: "inactive" },
  ];
  const products: string[] = [];
  for (const item of catalog) {
    const id = (
      await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, $4, $5) returning id", [tenant, item.name, item.name.split(" ")[0]!.toLowerCase() + "-" + unique(), item.price, item.status])
    ).rows[0].id as string;
    await query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, $3)", [tenant, id, item.stock]);
    products.push(id);
  }
  const orderIds = [
    await siteOrder(tenant, products[0]!, 2, "Cliente Um"),
    await siteOrder(tenant, products[4]!, 1, "Cliente Dois"),
    await siteOrder(tenant, products[3]!, 3, "Cliente Tres"),
  ];
  return { owner, tenant, products, orderIds };
}
