import { expect, test, type Page } from "@playwright/test";

import { login } from "./local-commerce";

/**
 * JON-266 F-marca — esqueleto da lista de pedidos e medida de CLS e INP em /painel e /painel/pedidos.
 *
 * O esqueleto aparece enquanto o servidor responde (a resposta é atrasada de propósito, só no navegador do teste).
 * CLS: soma dos `layout-shift` sem entrada recente do usuário. INP: a maior duração de interação (`event` com
 * `interactionId`; com menos de 50 interações o INP é a pior delas). Os tetos são os limites de "bom" do Web Vitals
 * (CLS 0,1; INP 200 ms) com folga de máquina compartilhada só no INP (500 ms, o limite de "ruim"); os valores
 * medidos saem no log do teste. Supabase local descartável, dados sintéticos, 3 perfis.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;

async function observe(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __perf: { cls: number; events: number[] } };
    w.__perf = { cls: 0, events: [] };
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as { hadRecentInput: boolean; value: number }[]) if (!e.hadRecentInput) w.__perf.cls += e.value;
      }).observe({ type: "layout-shift", buffered: true });
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as { interactionId?: number; duration: number }[]) if (e.interactionId) w.__perf.events.push(e.duration);
      }).observe({ type: "event", buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
    } catch {
      /* navegador sem esses tipos: a medida fica vazia e o teste acusa */
    }
  });
}
const perf = (page: Page) => page.evaluate(() => (window as unknown as { __perf: { cls: number; events: number[] } }).__perf);

test("esqueleto da lista de pedidos aparece enquanto a lista carrega e é trocado sem pular", async ({ page }) => {
  await login(page);
  await page.goto("/painel");
  await page.waitForLoadState("networkidle");
  // Atrasa só a resposta de servidor da navegação dentro do painel (a casca já está na tela).
  await page.route(/\/painel\/pedidos(\?|$)/, async (route) => {
    if (route.request().headers()["rsc"] === "1") await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  const link = isMobile(page)
    ? page.getByRole("navigation", { name: "Menu do celular" }).getByRole("link", { name: "Vendas" })
    : page.getByRole("navigation", { name: "Menu do painel" }).getByRole("button", { name: /Vendas/ });
  if (!isMobile(page)) {
    if ((await link.getAttribute("aria-expanded")) !== "true") await link.click();
    await page.getByRole("navigation", { name: "Menu do painel" }).getByRole("link", { name: "Pedidos", exact: true }).click();
  } else {
    await link.click();
  }
  const skeleton = page.getByRole("main").getByTestId("orders-skeleton");
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("main").getByRole("heading", { name: "Pedidos", exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(skeleton).toHaveCount(0);
});

/**
 * Regressão do CLS visto no rollout-replica (rollout-replica-shard 1/4, 0,2112 em /painel): o esqueleto do "O que fazer
 * agora" voltava por alguns quadros DEPOIS de o conteúdo aparecer. Causa: o ThemeProvider expunha um contexto cujo valor
 * muda logo depois da hidratação (snapshot do servidor "system:dark" contra o do navegador); o React não sabe quem
 * consome o contexto dentro de um <Suspense> já revelado e ainda não hidratado, então abandona a hidratação dessa
 * fronteira e a refaz no cliente, com o fallback primeiro. Regra: quando o esqueleto sai, não volta.
 */
test("o esqueleto do início do painel não volta depois de o conteúdo aparecer", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __skeleton: { shown: number; gone: boolean; back: number } };
    w.__skeleton = { shown: 0, gone: false, back: 0 };
    let present = false;
    new MutationObserver(() => {
      const now = document.querySelector('[data-testid="home-now-loading"]') !== null;
      if (now && !present) {
        if (w.__skeleton.gone) w.__skeleton.back += 1;
        else w.__skeleton.shown += 1;
      }
      if (!now && present) w.__skeleton.gone = true;
      present = now;
    }).observe(document, { childList: true, subtree: true });
  });
  await login(page);
  await page.goto("/painel");
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1500); // a refação da fronteira vinha até ~150 ms depois da hidratação; janela de observação
  const state = await page.evaluate(() => (window as unknown as { __skeleton: { shown: number; gone: boolean; back: number } }).__skeleton);
  expect(state.gone, "o conteúdo substituiu o esqueleto").toBe(true);
  expect(state.back, "o esqueleto voltou depois do conteúdo").toBe(0);
});

for (const path of ["/painel", "/painel/pedidos"]) {
  test(`CLS e INP em ${path}`, async ({ page }, info) => {
    await observe(page);
    await login(page);
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1200); // deixa os deslocamentos tardios acontecerem antes de medir

    // Interações reais: busca (abre e fecha), e no computador o grupo do menu; no celular a gaveta "Mais".
    const search = isMobile(page) ? page.getByRole("banner").getByTestId("header-search") : page.getByRole("navigation", { name: "Menu do painel" }).getByTestId("panel-search-trigger");
    await search.click();
    await page.keyboard.press("Escape");
    if (!isMobile(page)) {
      const group = page.getByRole("navigation", { name: "Menu do painel" }).getByTestId("nav-group-catalogo");
      await group.click();
      await group.click();
    }
    await page.waitForTimeout(300);
    const { cls, events } = await perf(page);
    const inp = events.length ? Math.max(...events) : 0;
    console.log(`MEDIDA ${info.project.name} ${path} CLS=${cls.toFixed(4)} INP=${Math.round(inp)}ms interações=${events.length}`);
    expect(events.length, "o navegador mediu as interações").toBeGreaterThan(0);
    expect(cls).toBeLessThanOrEqual(0.1);
    expect(inp).toBeLessThanOrEqual(500);
  });
}
