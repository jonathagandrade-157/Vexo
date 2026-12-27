/**
 * JON-222 visual 5, parte D (A4): a contagem de "produtos ativos sem
 * estoque" sai do banco, sem parar no limite de 1.000 linhas da API, com a
 * mesma regra da lista (isActiveWithoutStock) e só para quem pode ver os
 * produtos da loja.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const count = (userId: string, tenantId: string) =>
  asActor({ role: "authenticated", userId }, (c) => c.query<{ n: number }>("select public.count_active_products_without_stock($1) as n", [tenantId])).then(
    (r) => r.rows[0]!.n,
  );

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("contagem de produtos ativos sem estoque", () => {
  let fx: Fixtures;
  const run = randomUUID().slice(0, 8);
  let variantP = "";
  let variantM = "";

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      await giveUnlimitedPlan(c, [fx.tenantA, fx.tenantB]);
      // 1.005 ativos com estoque controlado e zerado (acima do limite de 1.000 linhas da API).
      await c.query(
        `with p as (
           insert into public.products (tenant_id, name, slug, price, status)
           select $1, 'Zerado ' || g, 'zerado-' || $2 || '-' || g, 10, 'active' from generate_series(1, 1005) g
           returning id
         )
         insert into public.product_inventory (tenant_id, product_id, stock_quantity) select $1, id, 0 from p`,
        [fx.tenantA, run],
      );
      // Não contam: com estoque, inativo zerado, ativo sem estoque controlado.
      const one = async (slug: string, status: string, stock: number | null) => {
        const id = (await c.query("insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $2, 10, $3) returning id", [fx.tenantA, slug + "-" + run, status])).rows[0].id;
        if (stock !== null) await c.query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, $3)", [fx.tenantA, id, stock]);
      };
      await one("com-estoque", "active", 3);
      await one("inativo-zerado", "inactive", 0);
      await one("sem-controle", "active", null);
      // Outra loja: um zerado que não entra na conta da loja A.
      const other = (await c.query("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Outra', $2, 10, 'active') returning id", [fx.tenantB, "outra-" + run])).rows[0].id;
      await c.query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, 0)", [fx.tenantB, other]);
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("conta acima de 1.000 produtos, só os ativos com estoque controlado e zerado", async () => {
    expect(await count(fx.userAOwner, fx.tenantA)).toBe(1005);
    expect(await count(fx.userBOwner, fx.tenantB)).toBe(1);
  });

  it("produto com variações: soma as linhas; zera só quando todas zeram", async () => {
    await withSuperuser(async (c) => {
      const id = (await c.query("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Variado', $2, 10, 'active') returning id", [fx.tenantA, "variado-" + run])).rows[0].id;
      const option = (await c.query("insert into public.product_options (tenant_id, product_id, name) values ($1, $2, 'Tamanho') returning id", [fx.tenantA, id])).rows[0].id;
      const value = async (label: string) =>
        (await c.query("insert into public.product_option_values (tenant_id, product_option_id, value) values ($1, $2, $3) returning id", [fx.tenantA, option, label])).rows[0].id;
      const variant = async (label: string) =>
        (await c.query("insert into public.product_variants (tenant_id, product_id, price, option_value_ids, is_active) values ($1, $2, 10, $3::uuid[], true) returning id", [fx.tenantA, id, [await value(label)]])).rows[0].id;
      const [p, m] = [await variant("P"), await variant("M")];
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, 0), ($1, $2, $4, 2)", [fx.tenantA, id, p, m]);
      variantP = p;
      variantM = m;
    });
    expect(await count(fx.userAOwner, fx.tenantA)).toBe(1005);
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 0 where variant_id = $1", [variantM]));
    expect(await count(fx.userAOwner, fx.tenantA)).toBe(1006);
    expect(variantP).toBeTruthy();
  });

  it("usuário de outra loja, sem loja ou sem login: recusa (42501)", async () => {
    for (const userId of [fx.userBOwner, fx.userOutsider]) {
      const error = await expectPgError(count(userId, fx.tenantA));
      expect((error as { code?: string }).code).toBe("42501");
    }
    const anon = await expectPgError(asActor({ role: "anon" }, (c) => c.query("select public.count_active_products_without_stock($1)", [fx.tenantA])));
    expect((anon as { code?: string }).code).toBe("42501");
  });
});
