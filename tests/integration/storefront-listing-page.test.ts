/**
 * JON-222 visual 4 (item D) — lista da vitrine paginada no banco.
 * `products.effective_price` (migration 20261225110000) é o preço que o
 * comprador paga, gerado pelo banco; a ordem por preço, feita no banco antes
 * do corte de 24, tem de bater com a regra de referência (`sortProducts`)
 * em todas as páginas. A consulta abaixo é a mesma que a vitrine pede ao
 * PostgREST (filtro de loja e ativos, ordem, desempate por criação e id).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LISTING_PAGE_SIZE, pageRange } from "@/features/storefront/listing-page";
import { sortProducts } from "@/features/storefront/listing-sort";
import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

interface Row {
  id: string;
  name: string;
  price: number;
  promotional_price: number | null;
  effective_price: number;
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("lista paginada da vitrine", () => {
  let fx: Fixtures;
  const total = 60;

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser((c) => giveUnlimitedPlan(c, [fx.tenantA]));
    await withSuperuser((c) =>
      c.query(
        `insert into public.products(tenant_id, name, slug, price, promotional_price, status, created_at)
         select $1, 'Item ' || lpad(g::text, 3, '0'), 'item-pag-' || g, 10 + (g * 37 % 200), case when g % 4 = 0 then round((10 + (g * 37 % 200)) * 0.6, 2) end, 'active', now() - (g || ' minutes')::interval
         from generate_series(1, $2::int) g`,
        [fx.tenantA, total],
      ),
    );
  });

  afterAll(async () => {
    await withSuperuser((c) => c.query("delete from public.products where tenant_id = $1 and slug like 'item-pag-%'", [fx.tenantA]));
    await pool.end();
  });

  const page = async (order: "asc" | "desc", n: number) => {
    const [from, to] = pageRange(n);
    const { rows } = await asActor({ role: "anon" }, (c) =>
      c.query<Row>(
        `select id, name, price::float8 as price, promotional_price::float8 as promotional_price, effective_price::float8 as effective_price
           from public.products
          where tenant_id = $1 and status = 'active' and slug like 'item-pag-%'
          order by effective_price ${order}, created_at desc, id desc
          offset $2 limit $3`,
        [fx.tenantA, from, to - from + 1],
      ),
    );
    return rows;
  };

  it("effective_price é o promocional quando houver, senão o preço, e acompanha mudanças", async () => {
    const { rows } = await withSuperuser((c) =>
      c.query<{ ok: boolean }>("select bool_and(effective_price = coalesce(promotional_price, price)) as ok from public.products where tenant_id = $1", [fx.tenantA]),
    );
    expect(rows[0]!.ok).toBe(true);
    const { rows: changed } = await withSuperuser((c) =>
      c.query<{ effective_price: string }>(
        "update public.products set promotional_price = 1.5 where tenant_id = $1 and slug = 'item-pag-1' returning effective_price",
        [fx.tenantA],
      ),
    );
    expect(Number(changed[0]!.effective_price)).toBe(1.5);
    await withSuperuser((c) => c.query("update public.products set promotional_price = null where tenant_id = $1 and slug = 'item-pag-1'", [fx.tenantA]));
  });

  it("ninguém escreve effective_price direto", async () => {
    const err = await expectPgError(
      withSuperuser((c) => c.query("update public.products set effective_price = 1 where tenant_id = $1 and slug = 'item-pag-2'", [fx.tenantA])),
    );
    expect(err.message).toMatch(/effective_price.*(DEFAULT|generated)/i);
  });

  it.each([
    ["menor-preco", "asc"],
    ["maior-preco", "desc"],
  ] as const)("ordem %s no banco = regra de referência, página por página (24 por página)", async (sort, order) => {
    const pages = [await page(order, 1), await page(order, 2), await page(order, 3)];
    expect(pages.map((p) => p.length)).toEqual([LISTING_PAGE_SIZE, LISTING_PAGE_SIZE, total - 2 * LISTING_PAGE_SIZE]);
    const all = pages.flat();
    const expected = sortProducts(all, sort).map((p) => p.effective_price);
    expect(all.map((p) => p.effective_price)).toEqual(expected);
    // O corte não quebra a ordem: o último da página 1 vem antes do primeiro da página 2.
    const [last, next] = [pages[0]!.at(-1)!.effective_price, pages[1]![0]!.effective_price];
    expect(order === "asc" ? last <= next : last >= next).toBe(true);
    expect(new Set(all.map((p) => p.id)).size).toBe(total);
  });
});
