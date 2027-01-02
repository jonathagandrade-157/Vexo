import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { ALL_FUNCTIONS, HOMOLOGATION_FUNCTIONS } from "../../features/marketing/site-functions";

/**
 * JON-274 — página inicial: promete só o que existe. Não usa banco: funciona com os planos presentes ou não.
 * Cobre: todos os links levam a rota existente, o selo "Em homologação" nos marketplaces (e só neles e no que
 * depende de conta real), a ação principal visível sem rolar no celular, sem rolagem lateral, axe AA nos dois
 * temas e o LCP medido no navegador.
 */

async function hrefs(page: Page) {
  return page.$$eval("a[href]", (links) => links.map((a) => a.getAttribute("href") ?? ""));
}

test.describe("página inicial: funções com prova", () => {
  test("todo link existe e todo âncora aponta para uma seção da página", async ({ page, request }) => {
    await page.goto("/");
    const all = [...new Set(await hrefs(page))];
    expect(all.length).toBeGreaterThan(5);

    const internal = all.filter((h) => h.startsWith("/"));
    for (const href of internal) {
      const res = await request.get(href, { maxRedirects: 0 });
      expect(res.status(), `${href} respondeu ${res.status()}`).toBeLessThan(400);
    }
    for (const href of all.filter((h) => h.startsWith("#"))) {
      await expect(page.locator(href), `âncora ${href}`).toHaveCount(1);
    }
    // Nada de link vazio, javascript: ou domínio de fora (a página não manda ninguém embora).
    expect(all.filter((h) => !h || h.startsWith("javascript:") || /^https?:/.test(h))).toEqual([]);
  });

  test("o selo 'Em homologação' aparece nos marketplaces e no que depende de conta real, e só neles", async ({ page }) => {
    await page.goto("/");
    const main = page.getByRole("main");
    const homologated = new Set(HOMOLOGATION_FUNCTIONS.map((fn) => fn.id));
    expect(homologated.has("marketplaces")).toBe(true);

    for (const fn of ALL_FUNCTIONS) {
      const card = main.locator(`[data-function="${fn.id}"]`);
      await expect(card, fn.id).toHaveCount(1);
      await expect(card.getByRole("heading", { level: 3, name: fn.name })).toBeVisible();
      if (homologated.has(fn.id)) {
        await expect(card.getByText("Em homologação", { exact: true }), fn.id).toBeVisible();
        await expect(card.getByText("Disponível", { exact: true })).toHaveCount(0);
      } else {
        await expect(card.getByText("Disponível", { exact: true }), fn.id).toBeVisible();
        await expect(card.getByText("Em homologação", { exact: true })).toHaveCount(0);
      }
    }
    await expect(main.getByTestId("badge-homologation")).toHaveCount(homologated.size);
  });

  test("proposta, grupos e uma ação principal; nada promete emissão de nota nem número inventado", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle("Only Seller — Venda no site e no balcão com um estoque só");
    const region = page.getByRole("main");
    await expect(region.getByRole("heading", { level: 1 })).toHaveText("Venda no site e no balcão com um estoque só");
    for (const title of ["Vender", "Controlar", "Saber quanto sobrou", "Organizar a equipe", "Dúvidas"]) {
      await expect(region.getByRole("heading", { level: 2, name: title, exact: true })).toBeVisible();
    }
    // Uma ação principal: "Começar o teste grátis" leva ao cadastro.
    const primary = page.getByRole("main").getByRole("link", { name: "Começar o teste grátis" }).first();
    await expect(primary).toHaveAttribute("href", "/cadastro");

    // As respostas ficam em <details> fechados: abre tudo para ler o texto como quem usa leitor de tela.
    await page.$$eval("details", (nodes) => nodes.forEach((n) => ((n as HTMLDetailsElement).open = true)));
    const text = (await page.getByRole("main").innerText()).toLowerCase();
    expect(text).not.toMatch(/emitimos|emissão automática|nota fiscal automática/);
    expect(text).toContain("ainda não prometemos a emissão");
    expect(text).toContain("exemplo com dados fictícios");
    // Sem número de clientes, depoimento ou preço fixo no texto da página.
    expect(text).not.toMatch(/\b\d+\s*(?:mil\s*)?(?:lojas|lojistas|clientes)\b/);

    const meta = await page.evaluate(() => ({
      og: document.querySelector('meta[property="og:title"]')?.getAttribute("content"),
      ogDescription: document.querySelector('meta[property="og:description"]')?.getAttribute("content"),
      siteName: document.querySelector('meta[property="og:site_name"]')?.getAttribute("content"),
    }));
    expect(meta.og).toBe("Only Seller — Venda no site e no balcão com um estoque só");
    expect(meta.ogDescription).toContain("Marketplaces em homologação");
    expect(meta.siteName).toBe("Only Seller");
  });

  test("celular: a ação principal aparece sem rolar, não há rolagem lateral e os toques têm 44 px", async ({ page }, info) => {
    await page.goto("/");
    const cta = page.getByRole("main").getByRole("link", { name: "Começar o teste grátis" }).first();
    await expect(cta).toBeVisible();
    const box = await cta.boundingBox();
    const viewport = page.viewportSize()!;
    expect(box!.y + box!.height, "a ação principal fica dentro da primeira tela").toBeLessThanOrEqual(viewport.height);
    expect(box!.height).toBeGreaterThanOrEqual(44);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, "rolagem lateral").toBeLessThanOrEqual(0);

    // Só o que é da página (header, main, footer): o servidor de desenvolvimento injeta fora deles o botão
    // "Open Next.js Dev Tools" (portal do Next), que não é conteúdo nem existe em produção.
    const small = await page.$$eval(":is(header, main, footer) :is(a[href], button, summary)", (nodes) =>
      nodes
        .map((n) => ({ text: (n.textContent ?? "").trim().slice(0, 30) || n.outerHTML.slice(0, 160), r: n.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && r.height > 0 && r.height < 44 && r.width < 44)
        .map(({ text }) => text),
    );
    expect(small, `${info.project.name}: alvo menor que 44 px`).toEqual([]);
  });

  for (const scheme of ["dark", "light"] as const) {
    test(`sem violação de acessibilidade (axe A e AA, tema ${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      // Abre todas as perguntas: o texto escondido também é lido por quem usa leitor de tela.
      await page.$$eval("details", (nodes) => nodes.forEach((n) => ((n as HTMLDetailsElement).open = true)));
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(
        results.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`),
      ).toEqual([]);
    });
  }

  test("LCP medido no navegador fica abaixo de 2,5 s", async ({ page }) => {
    // O limite de 2,5 s não muda. Em `next dev` a página compila sob demanda e carrega código sem otimizar, então o LCP
    // medido ali não é o do cliente. Ele é medido (e falha acima de 2,5 s) no build de produção: o runner
    // `npm run test:e2e:supabase` sobe `next start` e roda este mesmo teste nos três perfis.
    test.skip(
      process.env.E2E_SERVER_MODE === "development",
      "LCP só vale em build de produção; este servidor é de desenvolvimento (limite de 2,5 s mantido e medido no runner de produção).",
    );
    await page.addInitScript(() => {
      (window as unknown as { __lcp: number }).__lcp = 0;
      new PerformanceObserver((list) => {
        const last = list.getEntries().at(-1);
        if (last) (window as unknown as { __lcp: number }).__lcp = last.startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
    });
    await page.goto("/", { waitUntil: "load" });
    await page.waitForLoadState("networkidle");
    const lcp = await page.evaluate(() => (window as unknown as { __lcp: number }).__lcp);
    test.info().annotations.push({ type: "LCP", description: `${Math.round(lcp)} ms` });
    expect(lcp, "LCP (ms)").toBeGreaterThan(0);
    expect(lcp, "LCP (ms)").toBeLessThanOrEqual(2500);
  });
});
