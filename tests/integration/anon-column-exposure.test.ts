import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

/**
 * Minimização do que a chave anon/publishable lê (pública por definição).
 *
 * RLS decide as LINHAS; o grant decide as COLUNAS. Uma tabela com policy de
 * SELECT para anon e grant de tabela entrega ao anon toda coluna criada
 * depois, e foi assim que `product_inventory.average_cost_cents` (compras)
 * ficou legível pela API (corrigido na 20261222360000). Este teste lista
 * toda coluna que anon alcança numa tabela com policy anon/public e falha
 * se aparecer coluna nova fora da lista revisada abaixo.
 */
const runId = randomUUID().slice(0, 8);

/** O que a vitrine usa do estoque (embeds `product_inventory(stock_quantity)` e a policy). Mudou? Revise a exposição antes de atualizar. */
const REVIEWED_INVENTORY_COLUMNS = [
  "product_inventory.id",
  "product_inventory.product_id",
  "product_inventory.stock_quantity",
  "product_inventory.tenant_id",
  "product_inventory.variant_id",
];

/** Nomes que nunca devem chegar ao anon numa tabela com policy pública, salvo exceção revisada. */
const SENSITIVE = /cost|margin|secret|token|hash|internal|note|cpf|cnpj|document|address|street|pix|created_by|user_id|commission|threshold/i;
/** Exceção revisada: CEP de origem do frete, já exposto antes desta revisão e registrado para decisão do dono. */
const SENSITIVE_ALLOWED = new Set(["shipping_settings.origin_zip"]);

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("anon só lê as colunas revisadas", () => {
  let fx: Fixtures;
  let productId: string;

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (client) => {
      await giveUnlimitedPlan(client, [fx.tenantA]);
      const { rows } = await client.query<{ id: string }>(
        "insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, 100, 'active') returning id",
        [fx.tenantA, "Produto vitrine", `produto-vitrine-${runId}`],
      );
      productId = rows[0]!.id;
      await client.query(
        `insert into public.product_inventory (tenant_id, product_id, stock_quantity, low_stock_threshold, average_cost_cents)
         values ($1, $2, 7, 2, 4321)
         on conflict do nothing`,
        [fx.tenantA, productId],
      );
      await client.query("update public.product_inventory set average_cost_cents = 4321, low_stock_threshold = 2 where product_id = $1", [productId]);
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  async function anonColumns(): Promise<string[]> {
    const { rows } = await withSuperuser((c) =>
      c.query<{ col: string }>(
        `with t as (
           select distinct tablename from pg_policies
            where schemaname = 'public' and cmd in ('SELECT', 'ALL') and roles && array['anon', 'public']::name[]
         )
         select c.table_name || '.' || c.column_name as col
           from information_schema.column_privileges c join t on t.tablename = c.table_name
          where c.grantee = 'anon' and c.privilege_type = 'SELECT' and c.table_schema = 'public'
          order by 1`,
      ),
    );
    return rows.map((r) => r.col);
  }

  it("a vitrine continua lendo o saldo, mas custo e limite interno ficam fora do anon", async () => {
    const { rows } = await asActor({ role: "anon" }, (c) =>
      c.query<{ stock_quantity: number }>("select stock_quantity from public.product_inventory where product_id = $1", [productId]),
    );
    expect(rows).toEqual([{ stock_quantity: 7 }]);

    for (const column of ["average_cost_cents", "low_stock_threshold", "*"]) {
      const error = await expectPgError(
        asActor({ role: "anon" }, (c) => c.query(`select ${column} from public.product_inventory where product_id = $1`, [productId])),
      );
      expect(error.message).toMatch(/permission denied/i);
    }

    // A equipe com products.view continua vendo o custo pelo painel.
    const staff = await asActor({ role: "authenticated", userId: fx.userAOwner }, (c) =>
      c.query<{ average_cost_cents: string }>("select average_cost_cents from public.product_inventory where product_id = $1", [productId]),
    );
    expect(Number(staff.rows[0]!.average_cost_cents)).toBe(4321);
  });

  it("product_inventory expõe ao anon exatamente as colunas revisadas", async () => {
    const inventory = (await anonColumns()).filter((col) => col.startsWith("product_inventory."));
    expect(inventory).toEqual(REVIEWED_INVENTORY_COLUMNS);
  });

  it("nenhuma coluna com nome sensível chega ao anon numa tabela com policy pública (fora das exceções revisadas)", async () => {
    const exposed = (await anonColumns()).filter((col) => SENSITIVE.test(col.split(".")[1]!) && !SENSITIVE_ALLOWED.has(col));
    expect(exposed).toEqual([]);
  });
});
