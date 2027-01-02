import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * JON-270 — o vitest roda os ARQUIVOS de tests/integration em paralelo contra o mesmo banco. As linhas semeadas de
 * `features`, `plans` e `plan_features` (ex.: o recurso `coupons`, o plano `intermediate`) são globais: um teste que as
 * altera e commita, mesmo por um instante, derruba a checagem de plano de qualquer outro arquivo rodando ao lado
 * (foi assim que o checkout de cupom foi recusado como `coupon_invalid` de vez em quando no ci).
 *
 * Regra: teste de integração só altera `features`/`plan_features` com ids que ele mesmo criou.
 */
const DIR = "tests/integration";
const MUTATION = /(update\s+public\.(?:features|plan_features)|delete\s+from\s+public\.(?:features|plan_features)|insert\s+into\s+public\.plan_features)([^;`]*?)\[([^\]]*)\]/gs;
// Identificadores que recebem o id de uma linha semeada, achada por chave ou slug.
const SEEDED_ID = [
  /(\w+)\s*=\s*\w+\.find\(\(\w+\)\s*=>\s*\w+\.(?:key|slug)\s*===\s*["'][^"']+["']\)!?\.id/g,
];

export function sharedStateViolations(file: string, source: string): string[] {
  const seeded = new Set<string>();
  for (const re of SEEDED_ID) for (const m of source.matchAll(re)) seeded.add(m[1]!);
  // `select id from public.features where key = '…'` seguido de `X = rows[0]!.id`: o X também é semeado.
  for (const m of source.matchAll(/select\s+id\s+from\s+public\.(?:features|plans)\s+where\s+(?:key|slug)\s*=[^\n]*\n(?:[^\n]*\n){0,2}?\s*(?:const|let)?\s*(\w+)\s*=\s*\w+\[0\]!\.id/g)) seeded.add(m[1]!);
  const found: string[] = [];
  for (const m of source.matchAll(MUTATION)) {
    const params = m[3]!.split(",").map((p) => p.trim());
    for (const id of seeded) if (params.includes(id)) found.push(`${file}: "${m[1]!.replace(/\s+/g, " ")}" altera a linha semeada \`${id}\``);
  }
  return found;
}

/**
 * JON-270 (parte B) — o mesmo vale para o e2e, e vai além: no e2e o app roda contra o PostgREST, que guarda o cache do
 * esquema. Renomear/alterar uma função (ou ligar/desligar um gatilho) para "simular uma falha" muda um objeto GLOBAL,
 * aparece para qualquer outro teste e ainda deixa o recurso fora do ar por um tempo depois de desfeito (foi o que
 * derrubou `sale-profit.spec.ts` no rollout-replica). Simule a falha com dado da própria loja de teste.
 */
const E2E_DIR = "tests/e2e";
const E2E_FORBIDDEN: Array<[string, RegExp]> = [
  ["DDL em objeto global (alter/drop/create/truncate)", /\b(alter|drop|truncate)\s+(function|table|type|policy|role|database|system|extension|trigger|schema|sequence|view|index|materialized)\b|\bcreate\s+(or\s+replace\s+)?(function|trigger|policy|view|type|extension)\b|\btruncate\s+(table\s+)?public\./i],
  ["renomear objeto (rename to)", /\brename\s+to\b/i],
  ["ligar/desligar gatilho (enable/disable trigger)", /\b(enable|disable)\s+trigger\b/i],
  ["alterar linhas semeadas de features/plans/plan_features", /\b(update\s+public\.(features|plans|plan_features)|delete\s+from\s+public\.(features|plans|plan_features))\b/i],
  ["configuração de sessão que vaza da transação (set_config(..., false) ou set session)", /set_config\([^)]*,\s*false\s*\)|\bset\s+session\b/i],
];

export function e2eSharedStateViolations(file: string, source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  return E2E_FORBIDDEN.filter(([, re]) => re.test(code)).map(([why]) => `${file}: ${why}`);
}

function e2eFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? e2eFiles(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
}

describe("testes e2e não alteram objetos globais do banco", () => {
  it("nenhum arquivo de tests/e2e faz DDL, renomeia função, liga/desliga gatilho ou altera features/plans", () => {
    const violations = e2eFiles(E2E_DIR).flatMap((f) => e2eSharedStateViolations(f, readFileSync(f, "utf8")));
    expect(violations).toEqual([]);
  });

  it("a guarda pega o rename de função que derrubou o sale-profit", () => {
    const old = `await query("alter function public.margin_order(uuid, uuid) rename to margin_order_off");`;
    expect(e2eSharedStateViolations("a.spec.ts", old).length).toBeGreaterThanOrEqual(2);
  });

  it("a guarda pega desligar o gatilho de tenants e mexer em features", () => {
    expect(e2eSharedStateViolations("b.spec.ts", "alter table public.tenants disable trigger prevent_unauthorized_tenant_status_change;")).not.toEqual([]);
    expect(e2eSharedStateViolations("c.spec.ts", "update public.features set is_active = false where key = 'coupons'")).not.toEqual([]);
    expect(e2eSharedStateViolations("d.spec.ts", "select set_config('role', 'x', false)")).not.toEqual([]);
  });

  it("não acusa dado da própria loja de teste, nem set_config local, nem comentário que cita o padrão", () => {
    const ok = `
      // não usar: alter function ... rename to
      await query("update public.sale_margin_lines set unit_price_cents = 1 where margin_id = $1", [id]);
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      perform set_config('session_replication_role', 'replica', true);`;
    expect(e2eSharedStateViolations("e.spec.ts", ok)).toEqual([]);
  });
});

describe("testes de integração não alteram linhas semeadas e globais de features/plans", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".test.ts"));

  it("nenhum arquivo altera features/plan_features com id de linha semeada", () => {
    const violations = files.flatMap((f) => sharedStateViolations(f, readFileSync(join(DIR, f), "utf8")));
    expect(violations).toEqual([]);
  });

  it("a guarda pega o padrão antigo (desativar a feature `coupons` semeada)", () => {
    const old = `
      couponsFeatureId = featureRows.find((f) => f.key === "coupons")!.id;
      await asActor(master, (c) => c.query("update public.features set is_active = false where id = $1", [couponsFeatureId]), { commit: true });`;
    expect(sharedStateViolations("x.test.ts", old)).toHaveLength(1);
  });

  it("a guarda pega o padrão antigo (tirar `shipping` do plano semeado)", () => {
    const old = `
      const { rows: featureRows } = await withSuperuser((c) => c.query("select id from public.features where key = 'shipping'"));
      const shippingFeatureId = featureRows[0]!.id;
      await withSuperuser((c) => c.query("delete from public.plan_features where plan_id = $1 and feature_id = $2", [intermediatePlanId, shippingFeatureId]));`;
    expect(sharedStateViolations("y.test.ts", old).length).toBeGreaterThan(0);
  });

  it("não acusa o uso de recurso e plano criados pelo próprio teste", () => {
    const ok = `
      const featureId = await insertFeature("e3");
      await withSuperuser((c) => c.query("insert into public.plan_features (plan_id, feature_id) values ($1, $2)", [planId, featureId]));
      await asActor(master, (c) => c.query("update public.features set is_active = false where id = $1", [featureId]), { commit: true });`;
    expect(sharedStateViolations("z.test.ts", ok)).toEqual([]);
  });
});

/**
 * Testes que aplicam os rascunhos de `docs/drafts` fazem DDL (lock exclusivo em `tenants` e outras) numa transação que depois é
 * desfeita. Ao lado dos outros arquivos de `tests/integration`, que rodam em paralelo, isso dá "deadlock detected" em arquivos
 * que nada têm a ver com ele. Esses testes moram em `tests/sql-drafts/`, que o CI roda depois e separado.
 */
export function draftDdlViolations(file: string, source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  return /docs\/drafts\//.test(code) ? [`${file}: aplica docs/drafts (DDL) ao lado da suíte paralela; mova para tests/sql-drafts/`] : [];
}

describe("rascunhos de SQL não são aplicados dentro de tests/integration", () => {
  it("nenhum arquivo de tests/integration lê docs/drafts", () => {
    const files = e2eFiles(DIR);
    expect(files.length).toBeGreaterThan(10);
    expect(files.flatMap((f) => draftDdlViolations(f, readFileSync(f, "utf8")))).toEqual([]);
  });

  it("a pasta dos rascunhos não começa com `tests/integration`: o filtro do vitest é por substring e a traria de volta para a suíte paralela", () => {
    const script = readFileSync("package.json", "utf8").match(/"test:integration:drafts":\s*"vitest run ([^"]+)"/)?.[1];
    expect(script).toBeDefined();
    expect(script!.startsWith("tests/integration")).toBe(false);
    expect(script!.startsWith(DIR)).toBe(false);
  });

  it("a pasta dos rascunhos existe, tem os testes e o CI a roda como passo próprio depois da suíte paralela", () => {
    expect(e2eFiles("tests/sql-drafts").length).toBeGreaterThanOrEqual(3);
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const main = ci.indexOf("run: npx vitest run tests/integration\n");
    const drafts = ci.indexOf("run: npx vitest run tests/sql-drafts");
    expect(main).toBeGreaterThan(-1);
    expect(drafts).toBeGreaterThan(main);
  });

  it("a guarda pega a leitura de um rascunho e não acusa comentário que o cita", () => {
    expect(draftDdlViolations("a.test.ts", 'const SQL = readFileSync("docs/drafts/x.sql", "utf8");')).not.toEqual([]);
    expect(draftDdlViolations("b.test.ts", "// ver docs/drafts/x.sql\nconst a = 1;")).toEqual([]);
  });
});
