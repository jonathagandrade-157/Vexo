/**
 * JON-222 visual 4 — busca da vitrine sem diferença de acento nem de caixa.
 * `products.search_name` (migration 20261225120000) é gerada pelo banco com
 * `search_normalize`; a vitrine compara com o termo normalizado por
 * `searchNormalize`. As duas regras têm de dar o mesmo resultado, e a busca,
 * feita como anônimo (como a vitrine), acha "Cerâmica" por "ceramica" e por
 * "CERÂMICA", e "Tênis" por "tenis".
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { likePattern, searchNormalize } from "@/features/storefront/listing-page";
import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

// "Jarra de Cerâmica" com o acento digitado separado (e + ◌̂, forma NFD): o banco junta antes de tirar o acento.
const DECOMPOSED = "Jarra de Cera\u0302mica";
const NAMES = ["Cerâmica Azul", "Vaso de cerâmica", "Tênis de Corrida", "Prato Raso", "AÇÃO Ñandú Ÿ Øresund", DECOMPOSED];

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("busca da vitrine sem acento", () => {
  let fx: Fixtures;

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser((c) => giveUnlimitedPlan(c, [fx.tenantA]));
    await withSuperuser((c) =>
      c.query(
        `insert into public.products(tenant_id, name, slug, price, status)
         select $1, name, 'busca-acento-' || ord, 10, 'active' from unnest($2::text[]) with ordinality as t(name, ord)`,
        [fx.tenantA, NAMES],
      ),
    );
  });

  afterAll(async () => {
    await withSuperuser((c) => c.query("delete from public.products where tenant_id = $1 and slug like 'busca-acento-%'", [fx.tenantA]));
    await pool.end();
  });

  const search = async (term: string) => {
    const { rows } = await asActor({ role: "anon" }, (c) =>
      c.query<{ name: string }>(
        "select name from public.products where tenant_id = $1 and status = 'active' and slug like 'busca-acento-%' and search_name ilike $2 order by name",
        [fx.tenantA, likePattern(searchNormalize(term))],
      ),
    );
    return rows.map((row) => row.name);
  };

  it("o banco normaliza igual ao código", async () => {
    const { rows } = await withSuperuser((c) =>
      c.query<{ name: string; search_name: string }>("select name, search_name from public.products where tenant_id = $1 and slug like 'busca-acento-%'", [fx.tenantA]),
    );
    expect(rows).toHaveLength(NAMES.length);
    for (const row of rows) expect(row.search_name, row.name).toBe(searchNormalize(row.name));
    expect(rows.find((row) => row.name === DECOMPOSED)?.search_name).toBe("jarra de ceramica");
  });

  it("termo com acento separado (NFD) acha o mesmo que o termo composto", async () => {
    const decomposedTerm = "cera\u0302mica";
    expect(decomposedTerm).not.toBe("cerâmica");
    expect(await search(decomposedTerm)).toEqual(["Cerâmica Azul", DECOMPOSED, "Vaso de cerâmica"]);
  });

  it("usuário do painel (gerente) cria e edita produto: a coluna gerada roda com o papel dele", async () => {
    const actor = { role: "authenticated" as const, userId: fx.userAManager };
    const { rows } = await asActor(actor, async (c) => {
      await c.query("insert into public.products(tenant_id, name, slug, price, status) values ($1, 'Xícara Ágata', 'busca-acento-painel', 12, 'active')", [fx.tenantA]);
      await c.query("update public.products set name = 'Xícara Ágata Grande' where tenant_id = $1 and slug = 'busca-acento-painel'", [fx.tenantA]);
      return c.query<{ search_name: string }>("select search_name from public.products where tenant_id = $1 and slug = 'busca-acento-painel'", [fx.tenantA]);
    });
    expect(rows).toEqual([{ search_name: "xicara agata grande" }]);
  });

  it("'ceramica', 'CERÂMICA' e 'Cerâmica' acham os dois produtos de cerâmica", async () => {
    for (const term of ["ceramica", "CERÂMICA", "Cerâmica", "CERAMICA"]) expect(await search(term), term).toEqual(["Cerâmica Azul", DECOMPOSED, "Vaso de cerâmica"]);
  });

  it("'tenis' acha 'Tênis'; termo sem relação não acha nada", async () => {
    expect(await search("tenis")).toEqual(["Tênis de Corrida"]);
    expect(await search("TÊNIS de")).toEqual(["Tênis de Corrida"]);
    expect(await search("caneca")).toEqual([]);
  });

  it("ninguém escreve na coluna: o banco recusa", async () => {
    const err = await expectPgError(
      withSuperuser((c) => c.query("update public.products set search_name = 'x' where tenant_id = $1 and slug = 'busca-acento-1'", [fx.tenantA])),
    );
    expect(err.message).toMatch(/search_name.*(DEFAULT|generated)/i);
  });
});
