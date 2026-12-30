import { expect, test } from "@playwright/test";

import { login, query, tenantId, visual, watchErrors } from "./local-commerce";

/**
 * JON-185 no navegador (Supabase local descartável): o dono vê quem controla
 * cada dado, pede a prévia da troca para ERP conectado, é obrigado a decidir
 * as divergências, confirma e vê o histórico; depois volta ao nativo.
 */
test.describe("Sistema de gestão (ERP)", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("prévia, divergência com decisão explícita, troca e volta ao nativo", async ({ page }, info) => {
    test.setTimeout(120000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const owner = (await query("select user_id from public.tenant_members m join public.roles r on r.id = m.role_id where m.tenant_id = $1 and r.key = 'OWNER'", [tid])).rows[0]
      .user_id as string;

    const before = Number((await query("select count(*) as n from public.tenant_erp_mode_changes where tenant_id = $1", [tid])).rows[0].n);
    try {
      await login(page);
      await page.goto("/painel/configuracoes");
      await page.getByRole("link", { name: /Sistema de gestão/ }).click();
      await expect(page.getByRole("heading", { name: "Sistema de gestão (ERP)" })).toBeVisible();
      await expect(page.getByTestId("erp-authority-stock")).toContainText("Controlado pela Only Seller");

      await page.getByLabel("ERP conectado").check();
      await page.getByTestId("erp-name").fill("ERP E2E");
      await expect(page.getByTestId("erp-choose-stock-erp")).toBeChecked();
      await page.getByTestId("erp-submit").click();

      // O ERP ainda não mandou saldo: tudo diverge e a troca exige decisão.
      await expect(page.getByTestId("erp-divergences")).toBeVisible();
      await expect(page.getByTestId("erp-divergences")).toContainText("O ERP ainda não enviou o saldo deste item");
      await page.getByTestId("erp-submit").click();
      await expect(page.getByTestId("erp-message")).toContainText("Escolha qual saldo manter");
      await visual(page, info, "erp-previa-divergencias");

      await page.getByTestId("erp-resolution-keep").check();
      await page.getByTestId("erp-submit").click();
      await expect(page.getByTestId("erp-authority-stock")).toContainText("Controlado por ERP E2E");
      await expect(page.getByTestId("erp-authority-price")).toContainText("Controlado pela Only Seller");
      await expect(page.getByTestId("erp-pending-events")).toContainText("já foram confirmados");
      await expect(page.getByTestId("erp-history")).toContainText("mantido o saldo da Only Seller");
      await visual(page, info, "erp-conectado");

      // Volta ao nativo: nada pendente, sem divergência.
      await page.getByLabel("Only Seller como ERP principal").check();
      await page.getByTestId("erp-submit").click();
      await expect(page.getByTestId("erp-preview")).toContainText("Saldos conferidos");
      await page.getByTestId("erp-submit").click();
      await expect(page.getByTestId("erp-authority-stock")).toContainText("Controlado pela Only Seller");
      await expect(page.getByTestId("erp-history").locator("li")).toHaveCount(Math.min(before + 2, 20));
      expect(errors).toEqual([]);
    } finally {
      const { rows } = await query("select mode from public.tenant_erp_settings where tenant_id = $1", [tid]);
      if (rows[0]?.mode === "connected") await query("select public.erp_change_mode($1, 'native', '{}'::jsonb, null, 'keep_vexo')", [tid], owner);
    }
  });
});
