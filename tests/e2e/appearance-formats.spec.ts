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
      await expect(confirm).toContainText("Only Seller Commerce");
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

  test("modelos: miniatura de cada estrutura nas cores do editor, filtro por segmento, prévia com os produtos e confirmação antes de trocar", async ({ page }) => {
    test.setTimeout(120_000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const original = await saved(tid);
    const target = original.storefront_template === "beleza" ? "mercado" : "beleza";
    try {
      await login(page);
      await page.goto("/painel/aparencia");
      const selector = page.getByTestId("template-selector");
      const cards = selector.locator("button[data-template]");
      await expect(cards).toHaveCount(8);
      await expect(selector.getByTestId("template-thumbnail")).toHaveCount(8);
      // Miniaturas diferentes entre si (antes, o mesmo retângulo cinza em todas).
      const shapes = await selector.getByTestId("template-thumbnail").evaluateAll((nodes) => nodes.map((n) => n.innerHTML.replace(/style="[^"]*"/g, "")));
      expect(new Set(shapes).size).toBeGreaterThanOrEqual(7);
      // A cor primária do editor aparece na miniatura.
      await page.getByLabel("Cor primária", { exact: true }).fill("#336699");
      expect(await selector.getByTestId("template-thumbnail").first().evaluate((n) => n.innerHTML.includes("rgb(51, 102, 153)"))).toBe(true);
      await page.getByLabel("Cor primária", { exact: true }).fill(original.primary_color ?? "#000000");

      // Filtro por segmento: em Eletrônicos ficam os 5 modelos de antes e o Tecnologia.
      await selector.getByRole("button", { name: "Eletrônicos", exact: true }).click();
      await expect(selector.getByRole("button", { name: "Eletrônicos", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(cards).toHaveCount(6);
      await expect(selector.locator('button[data-template="tecnologia"]')).toHaveCount(1);
      await expect(selector.locator('button[data-template="mercado"], button[data-template="beleza"]')).toHaveCount(0);
      await selector.getByRole("button", { name: "Todos", exact: true }).click();
      await expect(cards).toHaveCount(8);

      // Clicar só muda a prévia (com os produtos da loja); nada grava antes de confirmar.
      const confirm = page.getByTestId("template-confirm");
      await selector.locator(`button[data-template="${target}"]`).click();
      await expect(selector.locator(`button[data-template="${target}"]`)).toHaveAttribute("aria-pressed", "true");
      await expect(confirm).toBeVisible();
      await expect.poll(() => previewTheme(page).then((t) => t.template)).toBe(target);
      await expect(page.frameLocator('iframe[title="Pré-visualização da loja"]').getByTestId("storefront-card").first()).toBeVisible();
      expect((await saved(tid)).storefront_template).toBe(original.storefront_template);

      await confirm.getByRole("button", { name: "Desfazer" }).click();
      await expect(confirm).toHaveCount(0);
      await expect.poll(() => previewTheme(page).then((t) => t.template)).toBe(original.storefront_template);

      await selector.locator(`button[data-template="${target}"]`).click();
      await confirm.getByRole("button", { name: "Aplicar modelo" }).click();
      await expect(page.getByRole("status")).toContainText("aplicado");
      await expect(confirm).toHaveCount(0);
      expect((await saved(tid)).storefront_template).toBe(target);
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
  // JON-222 visual 4 (revisão): no computador a prévia cortava a borda direita (clientWidth com padding) e ocupava só o terço de cima.
  test("prévia no computador: borda direita dentro do quadro e altura cheia, com a largura real de 1280", async ({ page }) => {
    const errors = watchErrors(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await login(page);
    await page.goto("/painel/aparencia");
    const container = page.getByTestId("preview-container");
    const frame = page.locator('iframe[title="Pré-visualização da loja"]');
    await expect(page.frameLocator('iframe[title="Pré-visualização da loja"]').locator("[data-storefront-template]")).toBeVisible();
    expect(await frame.getAttribute("width")).toBe("1280");
    await expect.poll(async () => {
      const box = (await container.boundingBox())!;
      const shot = (await frame.boundingBox())!;
      const inner = await container.evaluate((n) => {
        const st = getComputedStyle(n);
        return { left: parseFloat(st.paddingLeft) + n.clientLeft, right: parseFloat(st.paddingRight), top: parseFloat(st.paddingTop), bottom: parseFloat(st.paddingBottom), h: n.clientHeight };
      });
      const rightInside = shot.x + shot.width <= box.x + box.width - inner.right + 0.5;
      const contentHeight = inner.h - inner.top - inner.bottom;
      const fillsHeight = shot.height >= contentHeight - 2 && shot.height <= contentHeight + 0.5;
      return { rightInside, fillsHeight };
    }).toEqual({ rightInside: true, fillsHeight: true });
    // A loja dentro do quadro mostra o carrinho (último item do cabeçalho), que antes ficava cortado.
    const cart = page.frameLocator('iframe[title="Pré-visualização da loja"]').getByRole("link", { name: /carrinho/i }).first();
    await expect(cart).toBeVisible();
    const cartBox = (await cart.boundingBox())!;
    const frameBox = (await frame.boundingBox())!;
    expect(cartBox.x + cartBox.width).toBeLessThanOrEqual(frameBox.x + frameBox.width);
    expect(errors).toEqual([]);
  });
  // JON-222 visual 4 (revisão): a 360 a prévia fica no fim da página. Tocar num modelo traz o aviso para a tela; "Ver prévia" leva à prévia
  // (já no modo celular), com "Aplicar modelo" logo acima dela.
  test("Aparência a 360: do modelo à prévia e a Aplicar sem rolar a lista", async ({ page }) => {
    test.setTimeout(120_000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const original = await saved(tid);
    const target = original.storefront_template === "beleza" ? "mercado" : "beleza";
    try {
      await page.setViewportSize({ width: 360, height: 800 });
      await login(page);
      await page.goto("/painel/aparencia");
      await expect(page.locator('iframe[title="Pré-visualização da loja"]')).toHaveAttribute("width", "390");
      const card = page.getByTestId("template-selector").locator(`button[data-template="${target}"]`);
      await card.scrollIntoViewIfNeeded();
      await card.click();
      const confirm = page.getByTestId("template-confirm");
      await expect(confirm).toBeInViewport();
      await expect(confirm.getByRole("button", { name: "Aplicar modelo" })).toBeInViewport();
      await confirm.getByRole("link", { name: "Ver prévia" }).click();
      await expect(page.getByTestId("preview-template-actions")).toBeInViewport();
      await expect.poll(() => previewTheme(page).then((t) => t.template)).toBe(target);
      const bar = page.getByTestId("preview-template-actions");
      for (const button of await bar.getByRole("button").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await bar.getByRole("button", { name: "Aplicar modelo" }).click();
      await expect(page.getByRole("status")).toContainText("aplicado");
      await expect.poll(async () => (await saved(tid)).storefront_template).toBe(target);
      await expect(bar).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, original.storefront_template]);
    }
  });
  // JON-222 visual 4 (revisão): textos do painel em português simples; "Continuar" do cadastro sem ícone de brilho.
  test("textos: Sair no menu, modelos sem termos em inglês, Continuar do cadastro sem brilho", async ({ page, browser }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await login(page);
    await page.goto("/painel/aparencia");
    await expect(page.getByRole("button", { name: "Sair", exact: true }).first()).toBeVisible();
    await expect(page.getByText("Logout", { exact: true })).toHaveCount(0);
    const descriptions = await page.getByTestId("template-selector").innerText();
    expect(descriptions).not.toMatch(/storytelling|lifestyle|focado em convers/i);
    const anon = await browser.newContext({ viewport: { width: 360, height: 800 } });
    try {
      const signup = await anon.newPage();
      await signup.goto("/cadastro");
      const next = signup.getByRole("button", { name: "Continuar", exact: true });
      await expect(next).toBeVisible();
      await expect(next.locator(".material-symbols-outlined")).toHaveCount(0);
    } finally {
      await anon.close();
    }
  });
  // JON-222 visual 4 (revisão): empilhada, a escala usava o menor entre largura e altura e a prévia do celular saía com ~90 px.
  test("prévia em Celular: ocupa a largura útil a 360, tamanho real a 768, cabe e preenche a coluna a 1280; botões Computador/Celular", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page);
    const frameBox = async () => {
      const container = page.getByTestId("preview-container");
      await expect(page.locator('iframe[title="Pré-visualização da loja"]')).toHaveAttribute("width", "390");
      return container.evaluate((el) => {
        const style = getComputedStyle(el);
        const inner = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const innerHeight = el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
        const frame = el.querySelector("iframe")!.getBoundingClientRect();
        return { inner, innerHeight, width: frame.width, height: frame.height, pageOverflow: document.documentElement.scrollWidth - window.innerWidth };
      });
    };
    for (const [width, height] of [[360, 800], [768, 1024], [1280, 900]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("/painel/aparencia");
      const group = page.getByRole("group", { name: "Tamanho da prévia" });
      for (const name of ["Computador", "Celular"]) {
        const button = group.getByRole("button", { name, exact: true });
        await expect(button, `${width}`).toBeVisible();
        const box = (await button.boundingBox())!;
        expect(box.height, `${width} ${name}`).toBeGreaterThanOrEqual(44);
        expect(box.height, `${width} ${name} sem quebra de linha`).toBeLessThan(56);
      }
      await group.getByRole("button", { name: "Celular", exact: true }).click();
      await expect(group.getByRole("button", { name: "Celular", exact: true })).toHaveAttribute("aria-pressed", "true");
      await page.waitForTimeout(300);
      const box = await frameBox();
      expect(box.pageOverflow, `${width}`).toBeLessThanOrEqual(0);
      if (width === 360) {
        expect(box.width, "360").toBeGreaterThanOrEqual(box.inner * 0.95);
        expect(box.width, "360").toBeLessThanOrEqual(box.inner + 1);
      } else if (width === 768) {
        expect(Math.round(box.width), "768: tamanho real").toBe(390);
      } else {
        expect(box.height, "1280: cabe na coluna").toBeLessThanOrEqual(box.innerHeight + 1);
        // xl mantém o "contain": o quadro preenche a altura ou a largura da coluna.
        expect(Math.max(box.height / box.innerHeight, box.width / box.inner), "1280: preenche a coluna").toBeGreaterThan(0.97);
      }
    }
  });
});
