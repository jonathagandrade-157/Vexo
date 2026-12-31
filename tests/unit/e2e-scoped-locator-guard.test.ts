import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * JON-251 (parte B) — o React faz streaming do painel e da loja: o conteúdo de um <Suspense> chega primeiro num
 * <div hidden id="S:…"> e só depois é movido para o lugar. Enquanto isso, `page.getByText(…)` e `page.getByTestId(…)`
 * (que enxergam elemento oculto) acham DOIS elementos e o strict mode do Playwright reprova, de forma intermitente,
 * conforme o tempo do streaming (foi o que derrubou `merchant-orders` e `merchant-paid-after-cancel` no rollout-replica,
 * e antes `orders-table` e `home-now`).
 *
 * Regra: em tests/e2e, `page.getByText`, `page.getByTestId` e `page.getByRole` não são usados direto na página; o
 * locator parte de uma região (`page.getByRole("main")`, `banner`, `navigation`, `contentinfo`, `complementary`,
 * `dialog`, `alertdialog`), de um elemento já achado ou de outro locator.
 *
 * Arquivos antigos entram numa lista por arquivo (UNSCOPED_ALLOWLIST) com a contagem de hoje. É uma catraca:
 *  - arquivo novo, ou arquivo da lista com MAIS ocorrências, reprova;
 *  - arquivo com MENOS ocorrências também reprova, até a lista ser reduzida (a lista só encolhe).
 * Ao escopar um arquivo, baixe ou remova a linha dele aqui.
 */
const E2E_DIR = "tests/e2e";
const LANDMARKS = "main|banner|navigation|contentinfo|complementary|dialog|alertdialog";
const KINDS = ["getByText", "getByTestId", "getByRole"] as const;
type Kind = (typeof KINDS)[number];

export function unscopedLocatorCounts(source: string): Record<Kind, number> {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const counts: Record<Kind, number> = { getByText: 0, getByTestId: 0, getByRole: 0 };
  for (const kind of KINDS) {
    const re = kind === "getByRole" ? new RegExp(`\\bpage\\.getByRole\\((?!\\s*["'](?:${LANDMARKS})["'])`, "g") : new RegExp(`\\bpage\\.${kind}\\(`, "g");
    counts[kind] = [...code.matchAll(re)].length;
  }
  return counts;
}

function e2eFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? e2eFiles(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
}

/** Contagem de hoje por arquivo (getByText / getByTestId / getByRole). Só encolhe. */
export const UNSCOPED_ALLOWLIST: Record<string, [number, number, number]> = {
  "tests/e2e/action-feedback.spec.ts": [0, 1, 3],
  "tests/e2e/appearance-formats.spec.ts": [2, 10, 6],
  "tests/e2e/auth-email.spec.ts": [3, 0, 5],
  "tests/e2e/buttons.spec.ts": [0, 2, 0],
  "tests/e2e/buyer-orders.spec.ts": [1, 38, 10],
  "tests/e2e/buyer-resilience.spec.ts": [10, 0, 15],
  "tests/e2e/checkout-summary.spec.ts": [0, 9, 0],
  "tests/e2e/coupons.spec.ts": [5, 122, 23],
  "tests/e2e/home-now.spec.ts": [0, 0, 3],
  "tests/e2e/integration-crossings.spec.ts": [0, 11, 2],
  "tests/e2e/isolated-commerce.spec.ts": [30, 1, 58],
  "tests/e2e/local-commerce.ts": [0, 0, 6],
  "tests/e2e/master-cards.spec.ts": [0, 9, 5],
  "tests/e2e/master-motion.spec.ts": [3, 14, 2],
  "tests/e2e/merchant-after-sales.spec.ts": [0, 23, 2],
  "tests/e2e/merchant-catalog-cards.spec.ts": [1, 13, 2],
  "tests/e2e/merchant-catalog-variant-gap.spec.ts": [0, 4, 0],
  "tests/e2e/merchant-channel-listing-import.spec.ts": [1, 4, 1],
  "tests/e2e/merchant-channel-shopee.spec.ts": [2, 5, 5],
  "tests/e2e/merchant-channel-stock-reason.spec.ts": [0, 1, 0],
  "tests/e2e/merchant-channel-stock.spec.ts": [4, 6, 8],
  "tests/e2e/merchant-erp-connector.spec.ts": [1, 26, 1],
  "tests/e2e/merchant-erp-modes.spec.ts": [0, 19, 2],
  "tests/e2e/merchant-finance.spec.ts": [0, 28, 2],
  "tests/e2e/merchant-fiscal.spec.ts": [1, 43, 1],
  "tests/e2e/merchant-fulfillment.spec.ts": [0, 38, 2],
  "tests/e2e/merchant-inventory.spec.ts": [0, 39, 1],
  "tests/e2e/merchant-margin.spec.ts": [0, 15, 1],
  "tests/e2e/merchant-media.spec.ts": [1, 0, 9],
  "tests/e2e/merchant-pdv.spec.ts": [8, 11, 14],
  "tests/e2e/merchant-permissions.spec.ts": [2, 0, 8],
  "tests/e2e/merchant-purchases.spec.ts": [0, 34, 1],
  "tests/e2e/merchant-sales-summary.spec.ts": [0, 4, 0],
  "tests/e2e/merchant-sales-team.spec.ts": [1, 45, 9],
  "tests/e2e/merchant-serials.spec.ts": [2, 26, 10],
  "tests/e2e/order-pix-closed.spec.ts": [7, 0, 8],
  "tests/e2e/order-timeline.spec.ts": [7, 16, 13],
  "tests/e2e/orders-table.spec.ts": [0, 2, 0],
  "tests/e2e/panel-fonts.spec.ts": [0, 2, 2],
  "tests/e2e/panel-tasks.spec.ts": [5, 11, 3],
  "tests/e2e/product-page.spec.ts": [0, 35, 12],
  "tests/e2e/public-smoke.spec.ts": [0, 1, 6],
  "tests/e2e/receipt-staff-privacy.spec.ts": [0, 2, 0],
  "tests/e2e/signup-two-steps.spec.ts": [2, 4, 10],
  "tests/e2e/store-in-10-minutes.spec.ts": [0, 0, 5],
  "tests/e2e/storefront-empty-promotions.spec.ts": [1, 0, 0],
  "tests/e2e/storefront-identity.spec.ts": [1, 8, 5],
  "tests/e2e/storefront-listing.spec.ts": [0, 2, 1],
  "tests/e2e/storefront-mobile-search.spec.ts": [0, 2, 0],
  "tests/e2e/storefront-new-templates.spec.ts": [0, 19, 1],
  "tests/e2e/storefront-pagination.spec.ts": [0, 8, 0],
  "tests/e2e/storefront-product-cards.spec.ts": [0, 5, 5],
  "tests/e2e/storefront-results.spec.ts": [2, 19, 1],
  "tests/e2e/storefront-smoke.spec.ts": [0, 0, 8],
};

describe("locators do e2e partem de uma região, não da página inteira", () => {
  it("reconhece o defeito: as linhas antigas que derrubaram o rollout-replica são achadas", () => {
    const old = [
      `await expect(page.getByText("Este pedido está em um status final — nenhuma transição disponível.",{exact:true})).toBeVisible();`,
      `const task = page.getByTestId("panel-task-paid_after_cancel");`,
      `await page.getByRole("button",{name:"Avançar status",exact:true}).click();`,
    ].join("\n");
    expect(unscopedLocatorCounts(old)).toEqual({ getByText: 1, getByTestId: 1, getByRole: 1 });
  });

  it("aceita locator escopado, regiões e comentário", () => {
    const ok = [
      `const main = page.getByRole("main");`,
      `await expect(main.getByText("Pedido criado")).toBeVisible();`,
      `await expect(main.getByTestId("panel-task-paid_after_cancel")).toBeVisible();`,
      `const dialog = page.getByRole("dialog");`,
      `await page.getByRole('banner').getByRole("link", { name: "Entrar" }).click();`,
      `// page.getByText("comentado") não conta`,
      `/* page.getByTestId("x") */`,
    ].join("\n");
    expect(unscopedLocatorCounts(ok)).toEqual({ getByText: 0, getByTestId: 0, getByRole: 0 });
  });

  it("os dois specs do rollout-replica estão escopados (zero ocorrências)", () => {
    for (const file of ["merchant-orders.spec.ts", "merchant-paid-after-cancel.spec.ts"]) {
      expect(unscopedLocatorCounts(readFileSync(join(E2E_DIR, file), "utf8")), file).toEqual({ getByText: 0, getByTestId: 0, getByRole: 0 });
      expect(UNSCOPED_ALLOWLIST[join(E2E_DIR, file)], `${file} não pode voltar para a lista`).toBeUndefined();
    }
  });

  it("nenhum arquivo passa da lista, e a lista não guarda folga", () => {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const file of e2eFiles(E2E_DIR)) {
      seen.add(file);
      const found = unscopedLocatorCounts(readFileSync(file, "utf8"));
      const allowed = UNSCOPED_ALLOWLIST[file] ?? [0, 0, 0];
      KINDS.forEach((kind, i) => {
        if (found[kind] > allowed[i]!) problems.push(`${file}: ${found[kind]} × page.${kind}( sem escopo (permitido ${allowed[i]}). Parta de page.getByRole("main") ou de um elemento já achado.`);
        if (found[kind] < allowed[i]!) problems.push(`${file}: só ${found[kind]} × page.${kind}( sem escopo; baixe a lista (estava ${allowed[i]}).`);
      });
    }
    for (const file of Object.keys(UNSCOPED_ALLOWLIST)) if (!seen.has(file)) problems.push(`${file}: está na lista mas o arquivo não existe mais.`);
    expect(problems).toEqual([]);
  });
});
