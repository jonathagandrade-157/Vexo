import { expect, test, type Page } from "@playwright/test";

import { login, otherSlug, query, slug, visual, watchErrors } from "./local-commerce";

/**
 * JON-197 no navegador (Supabase local descartável, dados sintéticos):
 * abrir menu → Trials → filtrar → abrir loja → consultar assinatura →
 * voltar à mesma lista, com filtros, busca e foco preservados. Roda em
 * desktop, 390 px e 360 px, com movimento normal e reduzido. Uma conta de
 * teste vira MASTER só durante o cenário; os trials sintéticos e o papel são
 * removidos no fim.
 */
test.describe("Painel MASTER: navegação, filtros e retorno", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  async function openMenuIfMobile(page: Page, mobile: boolean) {
    if (!mobile) return;
    await page.getByTestId("master-menu-open").click();
    await expect(page.getByTestId("master-menu-open")).toHaveAttribute("aria-expanded", "true");
  }

  test("menu, Trials filtrado, detalhe da loja e volta à mesma lista", async ({ page }, info) => {
    test.setTimeout(180000);
    const mobile = info.project.name !== "chromium";
    if (info.project.name === "mobile-chromium") await page.setViewportSize({ width: 390, height: 844 });
    const errors = watchErrors(page);
    const manager = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const managerId = (await query("select id from auth.users where email = $1", [manager])).rows[0].id as string;
    const tid = (await query("select id from public.tenants where slug=$1", [slug])).rows[0].id as string;
    const otherTid = (await query("select id from public.tenants where slug=$1", [otherSlug])).rows[0].id as string;
    const otherStatus = (await query("select status from public.tenants where id=$1", [otherTid])).rows[0].status as string;

    // Trial vencido de verdade: sem assinatura que dê acesso (active/past_due conta como convertido, JON-222).
    const otherSub = (await query("select status from public.subscriptions where tenant_id = $1", [otherTid])).rows[0]?.status as string | undefined;
    await query("update public.subscriptions set status = 'trialing' where tenant_id = $1", [otherTid]);
    await query("delete from public.trial_records where tenant_id = any($1::uuid[])", [[tid, otherTid]]);
    await query("insert into public.trial_records (tenant_id, started_at, ends_at, status) values ($1, now() - interval '5 days', now() + interval '25 days', 'active'), ($2, now() - interval '40 days', now() - interval '10 days', 'expired')", [tid, otherTid]);

    try {
      // Login primeiro (o helper espera o /painel do lojista); o papel MASTER vale a partir da próxima página.
      await login(page, manager);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
      await page.goto("/master");
      await expect(page).toHaveTitle("Visão geral MASTER — Only Seller");
      const masthead = mobile ? page.getByRole("banner") : page.getByRole("navigation", { name: "Menu MASTER" });
      // F-marca: o master é o único painel com a marca da Only Seller (logo + selo MASTER, no canto superior esquerdo).
      const brand = masthead.getByTestId("master-brand");
      await expect(brand.getByRole("img", { name: "Only Seller", exact: true })).toBeVisible();
      await expect(brand.getByText("MASTER", { exact: true })).toBeVisible();

      // Menu: no celular, gaveta com Escape, toque fora e botão Fechar, sempre devolvendo o foco.
      if (mobile) {
        await expect(page.getByRole("navigation", { name: "Menu MASTER" }).first()).toBeHidden();
        const opener = page.getByTestId("master-menu-open");
        const drawer = page.getByTestId("master-menu-drawer");
        // JON-266: a saída (estado fechado) é mais rápida que a entrada (aberto): 120 ms ao sair, 200 ms ao entrar.
        await expect(drawer).toHaveCSS("transition-duration", "0.12s");
        await expect(drawer).toHaveCSS("transition-property", /^transform/);
        await openMenuIfMobile(page, true);
        await expect(drawer).toHaveCSS("transition-duration", "0.2s");
        await expect(page.getByTestId("master-menu-close")).toBeFocused();
        await expect.poll(async () => (await drawer.boundingBox())?.x).toBe(0);
        await page.keyboard.press("Escape");
        await expect(opener).toHaveAttribute("aria-expanded", "false");
        await expect(opener).toBeFocused();
        await openMenuIfMobile(page, true);
        const viewport = page.viewportSize()!;
        await page.mouse.click(viewport.width - 8, viewport.height / 2); // fundo escurecido, fora da gaveta
        await expect(opener).toHaveAttribute("aria-expanded", "false");
        await expect(opener).toBeFocused();
        await openMenuIfMobile(page, true);
        await page.getByTestId("master-menu-close").click();
        await expect(opener).toHaveAttribute("aria-expanded", "false");
        await openMenuIfMobile(page, true);
        await visual(page, info, "master-menu");
        await drawer.getByRole("link", { name: "Trials" }).click();
        await expect(opener).toHaveAttribute("aria-expanded", "false");
      } else {
        await expect(page.getByTestId("master-menu-open")).toBeHidden();
        await page.getByRole("navigation", { name: "Menu MASTER" }).getByRole("link", { name: "Trials" }).click();
      }

      // Trials: lista real (trial_records), filtros sempre visíveis.
      await expect(page).toHaveURL(/\/master\/trials$/);
      await expect(page.getByRole("heading", { name: "Trials", exact: true })).toBeVisible();
      await page.getByRole("main").getByTestId("master-filter-expired").click();
      await expect(page).toHaveURL(/trial=expired/);
      await expect(page.getByRole("main").getByTestId("master-filter-expired")).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("main").getByTestId("master-tenant-row")).toHaveCount(1);
      await expect(page.getByRole("main").getByTestId("master-tenant-row")).toContainText("Outra loja E2E");
      await expect(page.getByTestId("master-results")).toHaveCSS("animation-duration", "0.14s");

      await page.getByRole("main").getByTestId("master-filter-active").click();
      await expect(page).toHaveURL(/trial=active/);
      await page.getByLabel("Buscar", { exact: true }).fill(slug);
      await page.getByTestId("master-search-submit").click();
      await expect(page).toHaveURL(new RegExp(`trial=active&q=${slug}`));
      await expect(page.getByRole("main").getByTestId("master-filter-active")).toBeVisible();
      await expect(page.getByRole("main").getByTestId("master-tenant-row")).toHaveCount(1);
      await visual(page, info, "master-trials-filtrado");

      // Detalhe: consulta da assinatura; o voltar traz a mesma lista e devolve o foco.
      const row = page.getByRole("main").getByTestId("master-tenant-row");
      await row.locator("a[data-row-link]").click();
      await expect(page).toHaveURL(new RegExp(`/master/lojas/${tid}\\?voltar=`));
      await expect(page.getByText("Plano da loja", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("Status da assinatura")).toBeVisible();
      await expect(page.getByText(/^Em andamento — término em/)).toBeVisible();
      // A entrada (160 ms) termina sozinha; a captura espera o fim para não registrar o quadro esmaecido.
      await page.locator(".master-page-in").evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
      await visual(page, info, "master-loja-detalhe");
      await page.getByTestId("master-tenant-back").click();
      await expect(page).toHaveURL(new RegExp(`/master/trials\\?trial=active&q=${slug}#loja-${tid}$`));
      await expect(page.getByRole("main").getByTestId("master-filter-active")).toHaveAttribute("aria-current", "page");
      await expect(page.getByLabel("Buscar", { exact: true })).toHaveValue(slug);
      await expect(row.locator("a[data-row-link]")).toBeFocused();

      // Voltar do navegador também preserva a lista.
      await row.locator("a[data-row-link]").click();
      await expect(page.getByTestId("master-tenant-back")).toHaveText("← Trials");
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`trial=active&q=${slug}`));
      await expect(page.getByRole("main").getByTestId("master-tenant-row")).toHaveCount(1);

      // Ação autorizada: confirmação em texto só depois da resposta real (desktop; a loja volta ao status de antes).
      if (!mobile && (otherStatus === "active" || otherStatus === "suspended")) {
        await page.goto(`/master/lojas?q=${otherSlug}`);
        const other = page.getByRole("main").getByTestId("master-tenant-row");
        // Espera a lista assentar (uma linha só) antes de agir, como nos passos acima.
        await expect(other).toHaveCount(1);
        await expect(other).toContainText("Outra loja E2E");
        // JON-222 etapa 8: mudar o status fica no menu secundário da linha.
        await other.getByTestId("master-row-menu").click();
        await page.getByRole("menuitem", { name: otherStatus === "suspended" ? "Reativar loja" : "Suspender loja" }).click();
        await page.getByRole("dialog").getByRole("button", { name: /^(Reativar|Suspender)$/ }).click();
        await expect(other.getByTestId("confirm-dialog-success")).toHaveText(/Loja "Outra loja E2E" (suspensa|ativada|reativada)\./);
      }

      // Movimento reduzido: sem deslocamento nem esmaecimento, mesma navegação.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/master/lojas");
      await expect(page.getByRole("main").getByTestId("master-results")).toHaveCSS("animation-name", "none");
      if (mobile) {
        await expect(page.getByTestId("master-menu-drawer")).toHaveCSS("transition-property", "none");
        await openMenuIfMobile(page, true);
        await page.getByTestId("master-menu-drawer").getByRole("link", { name: "Trials" }).click();
      } else {
        await page.getByRole("navigation", { name: "Menu MASTER" }).getByRole("link", { name: "Trials" }).click();
      }
      await page.getByRole("main").getByTestId("master-filter-active").click();
      await expect(page.getByRole("main").getByTestId("master-filter-active")).toHaveAttribute("aria-current", "page");
      await page.getByRole("main").getByTestId("master-tenant-row").first().locator("a[data-row-link]").click();
      await expect(page.locator(".master-page-in")).toHaveCSS("animation-name", "none");
      await page.getByTestId("master-tenant-back").click();
      await expect(page.getByRole("main").getByTestId("master-filter-active")).toHaveAttribute("aria-current", "page");

      const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(width).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      // Limpeza independente por etapa; o status volta pela mesma RPC do MASTER, antes de remover o papel.
      await query("delete from public.trial_records where tenant_id = any($1::uuid[])", [[tid, otherTid]]).catch(() => undefined);
      if (otherSub) await query("update public.subscriptions set status = $2 where tenant_id = $1", [otherTid, otherSub]).catch(() => undefined);
      const now = (await query("select status from public.tenants where id=$1", [otherTid])).rows[0].status as string;
      if (now !== otherStatus) await query("select public.update_tenant_status($1, $2)", [otherTid, otherStatus], managerId);
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
  });
});
