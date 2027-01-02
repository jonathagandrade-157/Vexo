import { expect, test, type Locator, type Page } from "@playwright/test";

import { login, otherSlug, query, slug, watchErrors } from "./local-commerce";

/**
 * JON-222 etapa 8 — cards e indicadores do MASTER (Supabase local
 * descartável). O trial vencido fica como no banco real: 'active' com o
 * prazo passado (nada grava 'expired'). Aceite: "Trials expirados" conta o
 * vencido e abre a lista filtrada; "Abrir loja" é a ação em destaque e leva
 * ao detalhe com volta à mesma lista, busca, filtro e foco; ver vitrine e
 * mudar status ficam no menu, por teclado e toque; cancelar a confirmação
 * devolve o foco ao menu sem mudar nada; SUPPORT_AGENT não vê a ação de
 * status. A barra lateral recolhível no desktop segue como pendência à parte.
 */
test.describe("MASTER: cards, indicadores e ações da loja (JON-222 etapa 8)", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  async function press(target: Locator, touch: boolean) {
    if (touch) await target.tap();
    else await target.click();
  }

  async function statCard(page: Page, label: string) {
    return page.getByTestId("master-stat-card").filter({ hasText: label });
  }

  test("Trials expirados abre a lista filtrada; Abrir loja e o menu de ações", async ({ page }, info) => {
    test.setTimeout(180000);
    const touch = Boolean(info.project.use.hasTouch);
    const errors = watchErrors(page);
    const manager = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const managerId = (await query("select id from auth.users where email = $1", [manager])).rows[0].id as string;
    const tid = (await query("select id from public.tenants where slug=$1", [slug])).rows[0].id as string;
    const otherTid = (await query("select id, status from public.tenants where slug=$1", [otherSlug])).rows[0].id as string;
    const otherStatus = (await query("select status from public.tenants where id=$1", [otherTid])).rows[0].status as string;

    // As duas lojas vencem o trial. A outra fica sem assinatura que dê acesso (trialing): é "trial expirado".
    // A principal mantém a assinatura 'active' atribuída sem webhook: tem acesso, então NÃO é trial expirado.
    const otherSub = (await query("select status from public.subscriptions where tenant_id = $1", [otherTid])).rows[0]?.status as string | undefined;
    await query("update public.subscriptions set status = 'trialing' where tenant_id = $1", [otherTid]);
    expect((await query("select status from public.subscriptions where tenant_id = $1", [tid])).rows[0]?.status).toBe("active");
    await query("delete from public.trial_records where tenant_id = any($1::uuid[])", [[tid, otherTid]]);
    await query(
      "insert into public.trial_records (tenant_id, started_at, ends_at, status) values ($1, now() - interval '40 days', now() - interval '10 days', 'active'), ($2, now() - interval '40 days', now() - interval '10 days', 'active')",
      [tid, otherTid],
    );

    try {
      await login(page, manager);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
      await page.goto("/master");

      // Indicador: o trial vencido (ainda 'active' no banco) conta como expirado e ganha destaque.
      const expiredCard = await statCard(page, "Trials expirados");
      const expiredCount = Number((await expiredCard.locator("p").first().textContent())!.trim());
      const dbExpired = Number(
        (
          await query(
            `select count(*)::int as n from public.trial_records r
              where (r.status = 'expired' or (r.status = 'active' and r.ends_at <= now()))
                and not exists (select 1 from public.subscriptions s where s.tenant_id = r.tenant_id and s.status in ('active', 'past_due'))`,
          )
        ).rows[0].n,
      );
      expect(expiredCount).toBe(dbExpired);
      expect(expiredCount).toBeGreaterThanOrEqual(1);
      await expect(expiredCard).toHaveClass(/border-warning/);
      const activeCount = Number((await (await statCard(page, "Trials ativos")).locator("p").first().textContent())!.trim());
      expect(activeCount).toBe(Number((await query("select count(*)::int as n from public.trial_records where status = 'active' and ends_at > now()")).rows[0].n));

      // Abrir a lista filtrada: Enter no teclado (desktop) ou toque.
      if (touch) await expiredCard.tap();
      else {
        await expiredCard.focus();
        await page.keyboard.press("Enter");
      }
      await expect(page).toHaveURL(/\/master\/trials\?trial=expired$/);
      await expect(page.getByTestId("master-filter-expired")).toHaveAttribute("aria-current", "page");
      const row = page.getByTestId("master-tenant-row").filter({ hasText: "Outra loja E2E" });
      await expect(row).toHaveCount(1);
      await expect(row.getByTestId("master-row-trial").filter({ visible: true })).toHaveText(/^Trial vencido em /);
      await expect(page.getByTestId("master-tenant-row").filter({ has: page.locator(`a[href*="${tid}"]`) })).toHaveCount(0);

      // Busca e filtro na mesma lista.
      await page.getByLabel("Buscar", { exact: true }).fill(otherSlug);
      await press(page.getByTestId("master-search-submit"), touch);
      await expect(page).toHaveURL(new RegExp(`trial=expired&q=${otherSlug}`));

      // Ação em destaque: Abrir loja leva ao detalhe; voltar traz filtro, busca e foco.
      const open = row.getByTestId("master-row-open");
      await expect(open).toHaveText("Abrir loja");
      await press(open, touch);
      await expect(page).toHaveURL(new RegExp(`/master/lojas/${otherTid}\\?voltar=`));
      await press(page.getByTestId("master-tenant-back"), touch);
      await expect(page).toHaveURL(new RegExp(`/master/trials\\?trial=expired&q=${otherSlug}#loja-${otherTid}$`));
      await expect(page.getByLabel("Buscar", { exact: true })).toHaveValue(otherSlug);
      await expect(page.getByTestId("master-filter-expired")).toHaveAttribute("aria-current", "page");
      await expect(row.locator("a[data-row-link]")).toBeFocused();

      // Menu secundário: teclado no desktop (Enter abre, Esc fecha e devolve o foco), toque no celular.
      const menuButton = row.getByTestId("master-row-menu");
      if (touch) await menuButton.tap();
      else {
        await menuButton.focus();
        await page.keyboard.press("Enter");
      }
      const vitrine = page.getByRole("menuitem", { name: /Ver vitrine/ });
      await expect(vitrine).toHaveAttribute("href", `/loja/${otherSlug}`);
      await expect(vitrine).toHaveAttribute("target", "_blank");
      const statusLabel = otherStatus === "suspended" ? "Reativar loja" : otherStatus === "pending" ? "Ativar loja" : "Suspender loja";
      await expect(page.getByRole("menuitem", { name: statusLabel })).toBeVisible();
      if (!touch) {
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
        await expect(menuButton).toBeFocused();
        await page.keyboard.press("Enter");
      }

      // Status pede confirmação; cancelar não muda nada e devolve o foco ao botão do menu.
      await press(page.getByRole("menuitem", { name: statusLabel }), touch);
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await press(dialog.getByRole("button", { name: "Cancelar" }), touch);
      await expect(dialog).toBeHidden();
      await expect(menuButton).toBeFocused();
      expect((await query("select status from public.tenants where id=$1", [otherTid])).rows[0].status).toBe(otherStatus);

      // SUPPORT_AGENT: mesma lista e o menu só com a vitrine.
      await query("update public.platform_admins set role = 'SUPPORT_AGENT' where user_id = $1", [managerId]);
      await page.reload();
      await press(row.getByTestId("master-row-menu"), touch);
      await expect(page.getByRole("menuitem", { name: /Ver vitrine/ })).toBeVisible();
      await expect(page.getByTestId("master-row-status")).toHaveCount(0);

      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
      // A loja com assinatura ativa e trial vencido aparece como convertida na lista de lojas (tem acesso).
      await page.goto(`/master/lojas?q=${slug}`);
      await expect(
        page.getByTestId("master-tenant-row").filter({ has: page.locator(`a[href*="${tid}"]`) }).getByTestId("master-row-trial").filter({ visible: true }),
      ).toHaveText(/^Trial convertido/);
    } finally {
      if (otherSub) await query("update public.subscriptions set status = $2 where tenant_id = $1", [otherTid, otherSub]).catch(() => undefined);
      await query("delete from public.trial_records where tenant_id = any($1::uuid[])", [[tid, otherTid]]).catch(() => undefined);
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
  });
});
