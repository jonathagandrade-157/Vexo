import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { login, otherSlug, query, slug, unique, visual, watchErrors } from "./local-commerce";

/**
 * I-1 — central de configuração do MASTER. Supabase local descartável; DNS e Vercel trocados pelo servidor em loopback.
 * Prova: a matriz plano × recurso (só o MASTER grava, com confirmação de "isto afeta N lojas" e auditoria), "master desliga →
 * some" no painel do lojista, o portão do domínio próprio (recurso no plano E assinatura paga ativa: trial, plano sem o
 * recurso e assinatura suspensa negam), ações de domínio na ficha da loja (verificar, conectar à Vercel, remover com
 * confirmação), integrações da plataforma só como "configurada / falta configurar" (nunca o valor), suporte só lê, lojista
 * e visitante ficam fora, e axe AA claro e escuro.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1" || !process.env.E2E_DOMAIN_STUB_URL, "Only disposable loopback services.");

const STUB = process.env.E2E_DOMAIN_STUB_URL!;
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const DOMAIN_PAGE = "/painel/configuracoes/dominio";

async function stub(path: string, body?: unknown) {
  const response = await fetch(`${STUB}${path}`, { method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" } });
  return response.json();
}

async function ids() {
  const manager = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
  const managerId = (await query("select id from auth.users where email = $1", [manager])).rows[0].id as string;
  const tid = (await query("select id from public.tenants where slug=$1", [slug])).rows[0].id as string;
  const otherTid = (await query("select id from public.tenants where slug=$1", [otherSlug])).rows[0].id as string;
  return { manager, managerId, tid, otherTid };
}

async function asRole(page: Page, role: "MASTER" | "SUPPORT_AGENT") {
  const { manager, managerId } = await ids();
  await login(page, manager);
  await query("insert into public.platform_admins (user_id, role) values ($1, $2) on conflict (user_id) do update set role = $2", [managerId, role]);
  return managerId;
}

async function dropAdmin(managerId: string) {
  await query("delete from public.platform_admins where user_id = $1", [managerId]);
}

/** Uma segunda pessoa (o lojista) em outro contexto de navegador, para ver o que o master mudou. */
async function ownerPage(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await login(page);
  return { page, close: () => context.close() };
}

async function setSubscription(tid: string, plan: string, status: string) {
  await query("update public.subscriptions set plan_id = (select id from public.plans where slug = $2), status = $3 where tenant_id = $1", [tid, plan, status]);
}

test.describe("MASTER: central de configuração", () => {
  test.afterEach(async () => {
    await stub("/__reset", {});
  });

  test("portão do domínio próprio: pago libera; trial, plano sem o recurso e assinatura suspensa negam", async ({ page }) => {
    test.setTimeout(150_000);
    const { tid } = await ids();
    const original = (await query("select p.slug as plan, s.status from public.subscriptions s join public.plans p on p.id = s.plan_id where s.tenant_id = $1", [tid])).rows[0] as { plan: string; status: string };
    try {
      await login(page);
      const main = page.getByRole("main");

      await setSubscription(tid, "pro", "active");
      await page.goto(DOMAIN_PAGE);
      await expect(main.getByTestId("domain-add-form")).toBeVisible();
      await expect(main.getByTestId("domain-after-subscription")).toHaveCount(0);

      await setSubscription(tid, "pro", "trialing");
      await page.goto(DOMAIN_PAGE);
      const trial = main.getByTestId("domain-after-subscription");
      await expect(trial).toBeVisible();
      await expect(trial).toContainText("Disponível após a assinatura");
      await expect(main.getByTestId("domain-add-form")).toHaveCount(0);
      await expect(main.getByTestId("domain-see-plans")).toHaveAttribute("href", "/painel/assinatura");

      await setSubscription(tid, "basic", "active");
      await page.goto(DOMAIN_PAGE);
      await expect(main.getByTestId("domain-not-in-plan")).toBeVisible();
      await expect(main.getByTestId("domain-add-form")).toHaveCount(0);

      await setSubscription(tid, "pro", "suspended");
      await page.goto(DOMAIN_PAGE);
      await expect(main.getByTestId("domain-subscription-inactive")).toBeVisible();
      await expect(main.getByTestId("domain-add-form")).toHaveCount(0);
    } finally {
      await setSubscription(tid, original.plan, original.status);
    }
  });

  test("master desliga o recurso na matriz → some para o lojista; religa → volta (com confirmação e auditoria)", async ({ page, browser }, info) => {
    test.setTimeout(180_000);
    await stub("/__reset", {});
    const errors = watchErrors(page);
    const { tid } = await ids();
    await setSubscription(tid, "pro", "active");
    const managerId = await asRole(page, "MASTER");
    const owner = await ownerPage(browser, info.project.use.baseURL);
    const storesOnPro = Number((await query("select count(*)::int as n from public.subscriptions s join public.plans p on p.id = s.plan_id where p.slug = 'pro'")).rows[0].n);
    const since = (await query("select now() as t")).rows[0].t as Date;

    async function toggle(expected: "Retirar" | "Liberar") {
      await page.goto("/master/planos/matriz");
      const main = page.getByRole("main");
      const sw = main.locator('[data-testid="matrix-row"][data-feature="custom_domain"] [data-testid="matrix-switch"][data-plan="pro"]');
      await expect(sw).toBeEnabled();
      await sw.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText(`Isto afeta ${storesOnPro} ${storesOnPro === 1 ? "loja" : "lojas"} deste plano.`);
      await expect(dialog).toContainText("auditoria");
      await visual(page, info, `matriz-confirmacao-${expected.toLowerCase()}`);
      await dialog.getByRole("button", { name: expected, exact: true }).click();
      await expect(dialog).toBeHidden();
    }

    try {
      await page.goto("/master/planos/matriz");
      await visual(page, info, "master-matriz");

      // Antes: o lojista vê o formulário do domínio.
      await owner.page.goto(DOMAIN_PAGE);
      await expect(owner.page.getByRole("main").getByTestId("domain-add-form")).toBeVisible();

      await toggle("Retirar");
      await expect(page.getByRole("main").locator('[data-testid="matrix-row"][data-feature="custom_domain"] [data-plan="pro"]')).toHaveAttribute("data-state", "off");
      await owner.page.goto(DOMAIN_PAGE);
      await expect(owner.page.getByRole("main").getByTestId("domain-not-in-plan")).toBeVisible();
      await expect(owner.page.getByRole("main").getByTestId("domain-add-form")).toHaveCount(0);
      expect((await query("select count(*)::int as n from public.audit_logs where action = 'PLAN_FEATURE_DISABLED' and created_at >= $1", [since])).rows[0].n).toBeGreaterThanOrEqual(1);

      await toggle("Liberar");
      await owner.page.goto(DOMAIN_PAGE);
      await expect(owner.page.getByRole("main").getByTestId("domain-add-form")).toBeVisible();
      expect((await query("select count(*)::int as n from public.audit_logs where action = 'PLAN_FEATURE_ENABLED' and created_at >= $1", [since])).rows[0].n).toBeGreaterThanOrEqual(1);

      expect(errors.filter((message) => !message.startsWith("HTTP 3"))).toEqual([]);
    } finally {
      // Se algo falhou no meio, devolve o recurso ao plano pela própria matriz, como o master faria.
      const on = (await query("select count(*)::int as n from public.plan_features pf join public.plans p on p.id = pf.plan_id join public.features f on f.id = pf.feature_id where p.slug = 'pro' and f.key = 'custom_domain'")).rows[0].n;
      if (on === 0) await toggle("Liberar").catch(() => undefined);
      await owner.close();
      await dropAdmin(managerId);
    }
  });

  test("ficha da loja: domínios com registros esperados, verificar agora, conectar à Vercel e remover com confirmação", async ({ page }, info) => {
    test.setTimeout(180_000);
    await stub("/__reset", {});
    const { tid } = await ids();
    await setSubscription(tid, "pro", "active");
    const tag = unique();
    const domain = `central-${tag}.com.br`;
    const pending = `aguarda-${tag}.com.br`;
    await query("insert into public.tenant_domains (tenant_id, domain, domain_type, is_primary, status, verified_at) values ($1, $2, 'custom', false, 'active', now())", [tid, domain]);
    await query("insert into public.tenant_domains (tenant_id, domain, domain_type, is_primary, status) values ($1, $2, 'custom', false, 'pending')", [tid, pending]);
    const managerId = await asRole(page, "MASTER");
    const since = (await query("select now() as t")).rows[0].t as Date;
    try {
      await page.goto(`/master/lojas/${tid}`);
      const main = page.getByRole("main");
      const row = (name: string) => main.getByTestId("store-domain-row").filter({ hasText: name });

      await expect(row(domain)).toHaveAttribute("data-state", "not_connected");
      await expect(row(pending)).toHaveAttribute("data-state", "awaiting_dns");
      // Registros esperados: tipo e nome, sem nenhum valor secreto.
      const records = row(domain).getByTestId("store-domain-records");
      await expect(records).toContainText("TXT");
      await expect(records).toContainText("_vexo-challenge");
      await expect(records).toContainText("A");
      await visual(page, info, "master-loja-dominios");

      // Conectar à Vercel: age pela loja e o estado muda.
      await stub("/__vercel", { misconfigured: false, verified: true });
      await row(domain).getByTestId("domain-connect").click();
      await expect(row(domain).getByTestId("domain-connect-result")).toHaveText("Domínio conectado à Vercel.");
      await expect.poll(async () => (await query("select vercel_domain_status from public.tenant_domains where domain = $1", [domain])).rows[0].vercel_domain_status).toBe("registered");
      expect(Object.keys(await stub("/__domains"))).toContain(domain);
      await expect(row(domain).getByTestId("domain-connect")).toHaveCount(0);

      // Verificar agora.
      await row(domain).getByTestId("domain-recheck").click();
      await expect(row(domain).getByTestId("domain-recheck-result")).toHaveText("Estado na Vercel atualizado.");

      // Remover exige confirmação: cancelar não apaga; confirmar apaga do banco e da Vercel.
      await row(domain).getByTestId("domain-remove").click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText(domain);
      await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
      expect((await query("select count(*)::int as n from public.tenant_domains where domain = $1", [domain])).rows[0].n).toBe(1);
      await row(domain).getByTestId("domain-remove").click();
      await page.getByRole("dialog").getByRole("button", { name: "Remover domínio", exact: true }).click();
      await expect(row(domain)).toHaveCount(0);
      expect((await query("select count(*)::int as n from public.tenant_domains where domain = $1", [domain])).rows[0].n).toBe(0);
      expect(Object.keys(await stub("/__domains"))).not.toContain(domain);
      // A mudança fica na auditoria do banco (gatilho de tenant_domains).
      expect((await query("select count(*)::int as n from public.audit_logs where action = 'TENANT_DOMAIN_DELETED' and created_at >= $1", [since])).rows[0].n).toBeGreaterThanOrEqual(1);
    } finally {
      await query("delete from public.tenant_domains where tenant_id = $1 and domain = any($2::text[])", [tid, [domain, pending]]);
      await dropAdmin(managerId);
    }
  });

  test("integrações: configurada ou falta configurar, sem valor e sem campo de segredo; plano sem preço editável", async ({ page }, info) => {
    test.setTimeout(120_000);
    const managerId = await asRole(page, "MASTER");
    try {
      await page.goto("/master/configuracoes");
      const main = page.getByRole("main");
      const section = main.getByTestId("platform-integrations");
      await expect(section).toBeVisible();
      await expect(section.locator('[data-integration="vercel-domains"]')).toHaveAttribute("data-state", "configured");
      for (const id of ["mercado-livre", "shopee", "billing-gateway", "transactional-email", "sentry", "vercel-domains"]) await expect(section.locator(`[data-integration="${id}"]`)).toBeVisible();
      await expect(section.locator('[data-integration="ai"]')).toHaveAttribute("data-state", "not_built");
      await expect(section.locator('[data-integration="barcode-lookup"]')).toHaveAttribute("data-state", "not_built");
      // Nenhum campo para digitar segredo e nenhum valor de variável na página.
      await expect(section.locator("input, textarea")).toHaveCount(0);
      const html = await page.content();
      for (const secret of [process.env.VERCEL_API_TOKEN, process.env.VERCEL_PROJECT_ID, process.env.VERCEL_TEAM_ID, process.env.RESEND_API_KEY, process.env.SUPABASE_SECRET_KEY]) if (secret) expect(html).not.toContain(secret);
      await visual(page, info, "master-integracoes");

      // Preço do plano não se edita: só leitura, "definido na cobrança".
      await page.goto("/master/planos");
      await main.getByRole("link", { name: /Ver recursos de todos os planos/ }).click();
      await expect(page).toHaveURL(/\/master\/planos\/matriz/);
      await page.goto(`/master/planos/${(await query("select id from public.plans where slug = 'pro'")).rows[0].id}`);
      await expect(main.getByTestId("plan-price-readonly").first()).toContainText("definido na cobrança");
      await main.getByRole("button", { name: /Editar plano/ }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByTestId("plan-price-readonly")).toBeVisible();
      await expect(dialog.locator('input[name="monthlyPrice"], input[name="yearlyPrice"]')).toHaveCount(0);
    } finally {
      await dropAdmin(managerId);
    }
  });

  test("suporte só lê (matriz, plano, ficha da loja); lojista e visitante ficam fora", async ({ page, browser }, info) => {
    test.setTimeout(150_000);
    const { tid } = await ids();
    const domain = `suporte-${unique()}.com.br`;
    await query("insert into public.tenant_domains (tenant_id, domain, domain_type, is_primary, status, verified_at) values ($1, $2, 'custom', false, 'active', now())", [tid, domain]);
    const managerId = await asRole(page, "SUPPORT_AGENT");
    try {
      const main = page.getByRole("main");
      await page.goto("/master/planos/matriz");
      await expect(main.getByTestId("matrix-readonly")).toBeVisible();
      const switches = main.getByTestId("matrix-switch");
      expect(await switches.count()).toBeGreaterThan(0);
      for (const sw of await switches.all()) await expect(sw).toBeDisabled();

      const planId = (await query("select id from public.plans where slug = 'pro'")).rows[0].id as string;
      await page.goto(`/master/planos/${planId}`);
      await expect(main.getByTestId("plan-readonly")).toBeVisible();
      await expect(main.getByRole("button", { name: /Editar plano/ })).toHaveCount(0);
      await expect(main.getByTestId("limits-readonly")).toBeVisible();

      await page.goto(`/master/lojas/${tid}`);
      const row = main.getByTestId("store-domain-row").filter({ hasText: domain });
      await expect(row).toBeVisible();
      await expect(row.getByTestId("domain-connect")).toHaveCount(0);
      await expect(row.getByTestId("domain-remove")).toHaveCount(0);
      await expect(row.getByTestId("domain-recheck")).toHaveCount(0);
      await visual(page, info, "suporte-loja-dominios");

      await page.goto("/master/configuracoes");
      await expect(main.getByTestId("platform-integrations")).toBeVisible();

      const ownerContext = await browser.newContext({ baseURL: info.project.use.baseURL });
      const owner = await ownerContext.newPage();
      try {
        await login(owner);
        for (const path of ["/master/planos/matriz", "/master/configuracoes", `/master/lojas/${tid}`]) {
          await owner.goto(path);
          await expect(owner).toHaveURL(/\/painel/);
        }
      } finally {
        await ownerContext.close();
      }
      const guestContext = await browser.newContext({ baseURL: info.project.use.baseURL });
      const guest = await guestContext.newPage();
      try {
        await guest.goto("/master/planos/matriz");
        await expect(guest).toHaveURL(/\/login/);
      } finally {
        await guestContext.close();
      }
    } finally {
      await query("delete from public.tenant_domains where domain = $1", [domain]);
      await dropAdmin(managerId);
    }
  });

  test("axe AA, claro e escuro: matriz, plano, configurações e ficha da loja", async ({ page }, info) => {
    test.setTimeout(180_000);
    const { tid } = await ids();
    const domain = `axe-${unique()}.com.br`;
    await query("insert into public.tenant_domains (tenant_id, domain, domain_type, is_primary, status, verified_at) values ($1, $2, 'custom', false, 'active', now())", [tid, domain]);
    const managerId = await asRole(page, "MASTER");
    try {
      const planId = (await query("select id from public.plans where slug = 'pro'")).rows[0].id as string;
      for (const path of ["/master/planos/matriz", `/master/planos/${planId}`, "/master/configuracoes", `/master/lojas/${tid}`]) {
        await page.goto(path);
        await expect(page.getByRole("main")).toBeVisible();
        for (const scheme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme: scheme });
          await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
          await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation instanceof CSSTransition).map((animation) => animation.finished.catch(() => undefined))));
          if (path.includes("matriz") || path.endsWith("configuracoes")) await visual(page, info, `i1-${path.split("/").pop()}-${scheme}`);
          const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
          expect(results.violations.map((violation) => `${path} ${scheme} ${violation.id}: ${violation.nodes[0]?.target.join(" ")}`)).toEqual([]);
        }
      }
    } finally {
      await query("delete from public.tenant_domains where domain = $1", [domain]);
      await dropAdmin(managerId);
    }
  });
});
