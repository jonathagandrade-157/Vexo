import { expect, test, type Page } from "@playwright/test";

import { login, query, tenantId, watchErrors } from "./local-commerce";

/**
 * JON-222 ordem visual 3 (item 6) — formatos prontos de Aparência: filtro por
 * segmento, prévia real (o iframe é a loja de verdade) sem salvar nada,
 * "Desfazer" volta ao que estava e só "Aplicar formato" grava, pela mesma ação.
 */

async function previewTheme(page: Page) {
  const shell = page.frameLocator('iframe[title="Pré-visualização da loja"]').locator("[data-storefront-template]");
  return shell.evaluate((el) => ({
    template: el.getAttribute("data-storefront-template"),
    primary: getComputedStyle(el).getPropertyValue("--store-primary").trim().toUpperCase(),
    secondary: getComputedStyle(el).getPropertyValue("--store-secondary").trim().toUpperCase(),
  }));
}

async function saved(tid: string) {
  return (await query("select storefront_template, primary_color, secondary_color from public.tenants where id = $1", [tid])).rows[0] as {
    storefront_template: string;
    primary_color: string | null;
    secondary_color: string | null;
  };
}

test.describe("formatos prontos de Aparência", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "tela do painel no computador"));

  test("filtra por segmento, mostra na prévia real sem salvar, desfaz e aplica com confirmação", async ({ page }) => {
    test.setTimeout(120_000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const original = await saved(tid);
    try {
      await login(page);
      await page.goto("/painel/aparencia");
      const catalog = page.getByTestId("format-catalog");
      const cards = catalog.getByTestId("format-list").locator("li");
      await expect(cards).toHaveCount(64);
      await expect(page.getByText(/50 layouts/i)).toHaveCount(0);
      // As amostras saem com a cor exata do formato (as capturas antigas pareciam cinza por redução de cores do PNG).
      const swatches = async (name: string) =>
        cards.filter({ has: page.getByRole("heading", { name, exact: true }) }).locator("span[style]").evaluateAll((nodes) => nodes.map((n) => getComputedStyle(n).backgroundColor));
      expect(await swatches("Ateliê")).toEqual(["rgb(122, 62, 43)", "rgb(233, 216, 200)"]);
      expect(await swatches("Passarela")).toEqual(["rgb(255, 90, 54)", "rgb(42, 42, 42)"]);

      await catalog.getByRole("button", { name: "Calçados", exact: true }).click();
      await expect(catalog.getByRole("button", { name: "Calçados", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(cards).toHaveCount(6);
      await expect(cards.locator("h3")).toHaveText(["Pista", "Sola", "Couro", "Calçada", "Trilha", "Corrida"]);
      await expect.poll(() => previewTheme(page).then((t) => t.template)).toBe(original.storefront_template);
      // Os modelos novos também estão no catálogo: Corrida abre a prévia no modelo Tecnologia.
      await catalog.getByRole("button", { name: "Ver Corrida na prévia" }).click();
      await expect.poll(() => previewTheme(page).then((t) => t.template)).toBe("tecnologia");

      // Prévia: muda a loja do iframe, não grava nada.
      await catalog.getByRole("button", { name: "Ver Sola na prévia" }).click();
      const confirm = catalog.getByTestId("format-confirm");
      await expect(confirm).toContainText("Sola está na prévia");
      await expect(confirm).toContainText("VEXO Commerce");
      await expect.poll(() => previewTheme(page)).toEqual({ template: "commerce", primary: "#0B57C2", secondary: "#DCE9FB" });
      await expect(page.getByLabel("Cor primária", { exact: true })).toHaveValue(/#0b57c2/i);
      expect(await saved(tid)).toEqual(original);

      // Trocar de formato na prévia e desfazer volta ao original (não ao primeiro formato visto).
      await catalog.getByRole("button", { name: "Ver Trilha na prévia" }).click();
      await expect.poll(() => previewTheme(page).then((t) => t.template)).toBe("editorial");
      await confirm.getByRole("button", { name: "Desfazer" }).click();
      await expect(confirm).toHaveCount(0);
      await expect.poll(() => previewTheme(page).then((t) => t.template)).toBe(original.storefront_template);
      expect(await saved(tid)).toEqual(original);

      // Aplicar grava modelo e as duas cores pela ação de Aparência.
      await catalog.getByRole("button", { name: "Ver Pista na prévia" }).click();
      await confirm.getByRole("button", { name: "Aplicar formato" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Formato Pista aplicado." })).toBeVisible();
      await expect(confirm).toHaveCount(0);
      await expect.poll(() => saved(tid)).toEqual({ storefront_template: "fashion", primary_color: "#D7FF3E", secondary_color: "#23262B" });
      await page.reload();
      await expect(page.getByLabel("Cor primária", { exact: true })).toHaveValue(/#d7ff3e/i);
      expect(errors).toEqual([]);
    } finally {
      await query("update public.tenants set storefront_template = $2, primary_color = $3, secondary_color = $4 where id = $1", [
        tid,
        original.storefront_template,
        original.primary_color,
        original.secondary_color,
      ]);
    }
  });
});
