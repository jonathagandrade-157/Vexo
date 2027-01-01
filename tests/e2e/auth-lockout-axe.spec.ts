import AxeBuilder from "@axe-core/playwright";
import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

import { localAuthAdmin } from "./local-auth-mail";
import { hydrated, login, query } from "./local-commerce";

/**
 * K0 — acessibilidade (axe, WCAG 2 A e AA, tema claro e escuro) das telas novas: login bloqueado, recuperação em
 * duas telas, trocar senha (lojista e master), configurações do master e detalhe da loja com acesso bloqueado.
 * Com K0_SHOTS=<pasta>, também grava uma captura de cada tela (só para a revisão visual; nada vai para o repositório).
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1" || process.env.E2E_EMAIL_CONFIRMATION !== "1", "Requires isolated Auth and local Mailpit.");

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function scan(page: Page, name: string, found: string[], scheme: string) {
  await page.waitForLoadState("networkidle");
  // Depois de uma Server Action o Next troca o nó <title> (some por um instante): o axe só lê quando ele voltou.
  await expect(page).toHaveTitle(/.+/);
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  for (const v of results.violations) found.push(`${name}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
  const dir = process.env.K0_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-${scheme}-${name.replace(/\W+/g, "-")}.png`, fullPage: true });
}

for (const scheme of ["dark", "light"] as const) {
  test(`K0: telas novas sem violação (${scheme})`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const found: string[] = [];
    await query("delete from public.rate_limit_counters where key like 'authlock:%' or key like 'authrec:%' or key like 'auth:password_reset:%'");

    // Conta sintética com loja, para o bloqueio e o detalhe no master.
    const email = `axe-${randomBytes(6).toString("hex")}@example.test`;
    const created = await localAuthAdmin().auth.admin.createUser({ email, password: "Synthetic-axe-A9!", email_confirm: true });
    const nonce = randomBytes(4).toString("hex");
    const tenant = await query("select (public.create_tenant($1, $2)).id as id", [`Axe ${nonce}`, `axe-${nonce}`], created.data.user!.id);

    // Login bloqueado.
    for (const attempt of ["x-1", "x-2", "x-3"]) {
      await page.goto("/login");
      const main = page.getByRole("main");
      await main.getByLabel("E-mail", { exact: true }).fill(email);
      await main.getByLabel("Senha", { exact: true }).fill(attempt);
      const button = main.getByRole("button", { name: "Entrar na Only Seller", exact: true });
      await hydrated(button);
      await button.click();
      await expect(main.getByRole("alert")).toBeVisible();
    }
    await expect(page.getByRole("main").getByRole("alert")).toContainText(/bloqueado temporariamente/i);
    await scan(page, "login-bloqueado", found, scheme);

    // Recuperação: e-mail e código + senha.
    await page.goto("/recuperar-senha");
    await scan(page, "recuperar-email", found, scheme);
    await page.getByRole("main").getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByRole("main").getByRole("button", { name: "Enviar código", exact: true }).click();
    await expect(page.getByRole("main").getByTestId("recovery-code-step")).toBeVisible();
    await scan(page, "recuperar-codigo", found, scheme);

    // Painel do lojista e do master.
    const manager = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const managerId = (await query("select id from auth.users where email = $1", [manager])).rows[0].id as string;
    try {
      await login(page, manager);
      await page.goto("/painel/configuracoes/seguranca");
      await scan(page, "painel-seguranca", found, scheme);
      await page.getByRole("main").getByTestId("change-password-method-code").click();
      await scan(page, "painel-seguranca-codigo", found, scheme);

      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
      await page.goto("/master/seguranca");
      await scan(page, "master-seguranca", found, scheme);
      await page.goto("/master/configuracoes");
      await scan(page, "master-configuracoes", found, scheme);
      await page.goto(`/master/lojas/${tenant.rows[0].id}`);
      await expect(page.getByRole("main").getByTestId("owner-access-locked")).toBeVisible();
      await scan(page, "master-loja-bloqueada", found, scheme);
      await page.goto("/master/lojas");
      await expect(page.getByRole("main").getByTestId("master-row-locked").first()).toBeVisible();
      await scan(page, "master-lista-bloqueada", found, scheme);
      await page.goto("/master/administradores");
      await scan(page, "master-administradores", found, scheme);
    } finally {
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
    expect(found, `telas K0 em ${scheme}`).toEqual([]);
  });
}
