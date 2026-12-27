/**
 * JON-222 visual 6, parte 1 — botão base com estados.
 *
 * - painel: salvar mostra "Salvo" só depois da resposta do servidor, por ~2 s,
 *   sem mudar a largura, e anuncia em role="status"; erro do servidor vira
 *   "Tentar de novo"; sem JavaScript o formulário envia e grava;
 * - contraste AA do botão principal no claro e no escuro, alvo de 44 px;
 * - loja: toque duplo em "Adicionar ao carrinho" grava uma vez só;
 * - movimento reduzido: o spinner não gira e o botão não encolhe ao pressionar.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";

import { login, query, seedBuyerProduct, slug, tenantId } from "./local-commerce";

test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

async function whatsappForm(page: Page) {
  await page.goto("/painel/configuracoes/pedidos");
  const form = page.locator("form").filter({ has: page.getByLabel("Número do WhatsApp", { exact: true }) });
  return { form, field: form.getByLabel("Número do WhatsApp", { exact: true }), button: form.locator("button[type=submit]") };
}

async function contrast(button: Locator) {
  return button.evaluate((element) => {
    const parse = (value: string) => {
      const match = value.match(/rgba?\(([^)]+)\)/);
      const parts = (match?.[1] ?? "0 0 0").split(/[\s,/]+/).filter(Boolean).map(Number);
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
    };
    const luminance = (rgb: number[]) => {
      const [r = 0, g = 0, b = 0] = rgb.map((channel) => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const style = getComputedStyle(element);
    const [l1 = 0, l2 = 0] = [luminance(parse(style.color)), luminance(parse(style.backgroundColor))].sort((a, b) => b - a);
    return (l1 + 0.05) / (l2 + 0.05);
  });
}

test.describe("botão base (visual 6, parte 1)", () => {
  test.describe.configure({ mode: "serial" });

  let original: string | null = null;
  test.beforeAll(async () => {
    original = (await query("select whatsapp_phone from public.tenants where id=$1", [await tenantId()])).rows[0].whatsapp_phone ?? null;
  });
  test.afterAll(async () => {
    await query("update public.tenants set whatsapp_phone=$2 where id=$1", [await tenantId(), original]);
  });

  test("salvar: 'Salvo' só depois do servidor, ~2 s, largura fixa, anunciado; erro vira 'Tentar de novo' até mexer no formulário", async ({ page }) => {
    await login(page);
    const { form, field, button } = await whatsappForm(page);
    await expect(button).toHaveAccessibleName("Salvar");
    await expect(button).toHaveAttribute("data-phase", "ready");
    // O que aparece é só o rótulo atual (os outros só guardam a largura).
    expect(await button.innerText()).toBe("Salvar");
    const before = (await button.boundingBox())!;
    expect(before.height).toBeGreaterThanOrEqual(44);

    await field.fill("(11) 98888-7777");
    await button.click();
    await expect(button).toHaveAttribute("data-phase", "success");
    await expect(button).toHaveAccessibleName("Salvo");
    expect((await query("select whatsapp_phone from public.tenants where id=$1", [await tenantId()])).rows[0].whatsapp_phone).toContain("11988887777");
    const during = (await button.boundingBox())!;
    expect(Math.abs(during.width - before.width)).toBeLessThan(0.5);
    await expect(form.locator("[role=status]").filter({ hasText: /^Salvo$/ })).toHaveCount(1);
    // Volta sozinho para "Salvar" (~2 s).
    await expect(button).toHaveAccessibleName("Salvar", { timeout: 4000 });
    await expect(button).toHaveAttribute("data-phase", "ready");

    // Falha do servidor: número inválido.
    await field.fill("123");
    await button.click();
    await expect(button).toHaveAttribute("data-phase", "failed");
    await expect(button).toHaveAccessibleName(/Tentar de novo/);
    expect(Math.abs((await button.boundingBox())!.width - before.width)).toBeLessThan(0.5);
    await expect(form.locator("[role=status]").filter({ hasText: /tente de novo/i })).toHaveCount(1);
    // Continua em "Tentar de novo" (não some sozinho) até mexer no formulário ou enviar de novo.
    await page.waitForTimeout(2500);
    await expect(button).toHaveAccessibleName(/Tentar de novo/);
    // Mexeu no formulário: volta ao rótulo normal (o aviso do erro continua).
    await field.fill("(11) 97777-6666");
    await expect(button).toHaveAccessibleName("Salvar");
    await expect(button).toHaveAttribute("data-phase", "ready");
    await button.click();
    await expect(button).toHaveAccessibleName("Salvo");
  });

  test("contraste AA do botão principal no claro e no escuro", async ({ page }) => {
    await login(page);
    const { button } = await whatsappForm(page);
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      expect(await contrast(button), theme).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("sem JavaScript o formulário envia e grava", async ({ page, browser }) => {
    await login(page);
    const context = await browser.newContext({ javaScriptEnabled: false, storageState: await page.context().storageState() });
    const noJs = await context.newPage();
    const { field, button } = await whatsappForm(noJs);
    await field.fill("(11) 96666-5555");
    await button.click();
    await expect(noJs.getByText(/salv/i).first()).toBeVisible();
    expect((await query("select whatsapp_phone from public.tenants where id=$1", [await tenantId()])).rows[0].whatsapp_phone).toContain("11966665555");
    await context.close();
  });

  test("loja: toque duplo em 'Adicionar ao carrinho' grava uma vez só", async ({ page }) => {
    const product = await seedBuyerProduct(10);
    await page.goto(`/loja/${slug}/produto/${product.productSlug}`);
    const button = page.getByTestId("add-to-cart-submit");
    await expect(button).toBeVisible();
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await button.dblclick();
    await expect(button).toHaveAttribute("data-phase", "success");
    await expect(button).toHaveAccessibleName(/Adicionado/);
    const total = (await query("select coalesce(sum(quantity),0)::int as total from public.cart_items where product_id=$1", [product.productId])).rows[0].total;
    expect(total).toBe(1);
  });

  test("movimento reduzido: spinner parado e sem encolher ao pressionar", async ({ page }) => {
    const product = await seedBuyerProduct(10);
    // Segura a resposta da Server Action para o botão ficar em "trabalhando".
    await page.route(`**/loja/${slug}/produto/**`, async (route) => {
      if (route.request().method() === "POST") await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
    for (const motion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion: motion });
      await page.goto(`/loja/${slug}/produto/${product.productSlug}`);
      const button = page.getByTestId("add-to-cart-submit");
      await expect(button).toBeVisible();
      // Fora do estado trabalhando nada gira (nem escondido).
      expect(await button.locator("[data-spinner]").evaluate((element) => getComputedStyle(element).animationName), motion).toBe("none");

      const box = (await button.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(300);
      // Tailwind v4: `scale-*` usa a propriedade CSS `scale`.
      const scale = await button.evaluate((element) => getComputedStyle(element).scale);
      // Sai de cima antes de soltar: não envia.
      await page.mouse.move(0, 0);
      await page.mouse.up();
      if (motion === "reduce") expect(scale).not.toMatch(/0\.97|97%/);
      else expect(scale).toMatch(/0\.97|97%/);

      await button.click();
      await expect(button).toHaveAttribute("data-phase", "working");
      await expect(button).toBeDisabled();
      const spin = await button.locator("[data-spinner]").evaluate((element) => getComputedStyle(element).animationName);
      expect(spin, motion).toBe(motion === "reduce" ? "none" : "spin");
      await expect(button).toHaveAttribute("data-phase", "success");
    }
  });
});
