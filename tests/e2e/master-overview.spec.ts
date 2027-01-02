import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { login, otherSlug, query, settleColorTransitions, slug, visual, watchErrors } from "./local-commerce";

/**
 * JON-266 D — painel MASTER: "o que precisa de atenção", indicadores com fonte, lista de lojas e detalhe (Supabase local descartável).
 *
 * Aceite: atenção por urgência com link direto; indicadores batem com o banco (SQL independente do código); lista com busca,
 * filtros, ordem por MRR e estado preservado ao voltar do detalhe; detalhe com cobranças, canais e histórico; ação sensível com
 * confirmação e auditoria; SUPPORT_AGENT sem nenhum valor em dinheiro (nem no HTML); lojista (OWNER) e visitante fora do MASTER;
 * axe AA em tema escuro e claro. Todo estado alterado volta ao que era no `finally`.
 */
test.describe("MASTER: visão geral, lojas e detalhe (JON-266 D)", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  const MANAGER_EMAIL = () => (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
  const BRL = (cents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100).replace(/\u00a0/g, " ");
  const textOf = async (locator: ReturnType<Page["locator"]>) => ((await locator.textContent()) ?? "").replace(/\u00a0/g, " ");

  interface Scenario {
    managerId: string;
    tid: string;
    otherTid: string;
    planId: string;
    restore: () => Promise<void>;
  }

  /**
   * Cenário sintético, em cima das duas lojas do e2e:
   *  - loja A: assinatura vencida (past_due) com fatura aberta de 10 dias (R$ 123,45), cobrança falha há 2 dias (R$ 49,90) e canal Shopee a reconectar;
   *  - loja B: trial que acaba em 3 dias e canal Mercado Livre com a última sincronização falha.
   */
  async function seed(): Promise<Scenario> {
    const manager = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const managerId = (await query("select id from auth.users where email = $1", [manager])).rows[0].id as string;
    const tid = (await query("select id from public.tenants where slug=$1", [slug])).rows[0].id as string;
    const otherTid = (await query("select id from public.tenants where slug=$1", [otherSlug])).rows[0].id as string;
    const before = (await query("select tenant_id, id, plan_id, status, billing_cycle, trial_end from public.subscriptions where tenant_id = any($1::uuid[])", [[tid, otherTid]])).rows as Array<{
      tenant_id: string;
      id: string;
      plan_id: string;
      status: string;
      billing_cycle: string | null;
      trial_end: string | null;
    }>;
    // O teste de ação sensível suspende uma loja pela tela: guarda a situação das lojas para devolver no fim.
    const tenantsBefore = (await query("select id, status from public.tenants where id = any($1::uuid[])", [[tid, otherTid]])).rows as Array<{ id: string; status: string }>;
    const trialsBefore = (await query("select * from public.trial_records where tenant_id = any($1::uuid[])", [[tid, otherTid]])).rows as Array<Record<string, unknown>>;
    const invoiceIds: string[] = [];
    // Canal que a loja de teste já tinha (outros specs deixam conexões): o cenário muda só o estado dessa linha e devolve o original.
    const connectionIds: string[] = [];
    const connectionsBefore: Array<{ id: string; status: string; sync_status: string; last_sync_error_code: string | null }> = [];
    let platformAdminTouched = false;

    // Devolve TUDO ao que era, mesmo quando o cenário falhou no meio (o seed chama isto antes de relançar o erro): uma assinatura
    // esquecida no plano do cenário, que não tem limites, faria todo spec seguinte falhar com PLAN_LIMIT_UNAVAILABLE no banco compartilhado.
    // Cada passo roda mesmo que o anterior falhe; o primeiro erro é relançado no fim, para uma volta incompleta nunca passar calada.
    const restore = async () => {
      const failures: unknown[] = [];
      const step = async (run: () => Promise<unknown>) => {
        try {
          await run();
        } catch (error) {
          failures.push(error);
        }
      };
      await step(() => query("delete from public.sales_channel_connections where id = any($1::uuid[])", [connectionIds]));
      for (const row of connectionsBefore) {
        await step(() => query("update public.sales_channel_connections set status = $2, sync_status = $3, last_sync_error_code = $4 where id = $1", [row.id, row.status, row.sync_status, row.last_sync_error_code]));
      }
      await step(() => query("delete from public.billing_invoices where id = any($1::uuid[])", [invoiceIds]));
      await step(() => query("delete from public.trial_records where tenant_id = any($1::uuid[])", [[tid, otherTid]]));
      for (const row of trialsBefore) {
        await step(() => query("insert into public.trial_records (tenant_id, started_at, ends_at, status) values ($1, $2, $3, $4)", [row.tenant_id, row.started_at, row.ends_at, row.status]));
      }
      for (const row of before) {
        await step(() => query("update public.subscriptions set status = $2, billing_cycle = $3, plan_id = $4, trial_end = $5 where id = $1", [row.id, row.status, row.billing_cycle, row.plan_id, row.trial_end]));
      }
      // `tenants.status` só muda por administrador MASTER da plataforma (gatilho do banco), então a volta é feita como o MASTER sintético.
      for (const row of tenantsBefore) {
        await step(() => query("update public.tenants set status = $2 where id = $1 and status is distinct from $2", [row.id, row.status], managerId));
      }
      if (platformAdminTouched) await step(() => query("delete from public.platform_admins where user_id = $1", [managerId]));
      if (failures.length > 0) throw new Error(`Cenário MASTER não foi desfeito por completo (${failures.length} passo(s)): ${String(failures[0])}`);
    };

    try {
      // O plano semeado não tem preço, e o e2e não altera plano semeado (guarda do banco compartilhado): usa o próprio, inativo, de slug
      // fixo (uma linha só, reaproveitada a cada execução, já que o guarda também impede apagar). As assinaturas voltam ao plano de
      // antes no fim.
      const planPrices = (
        await query(
          `insert into public.plans (slug, name, monthly_price, yearly_price, trial_days, is_active) values ('e2e-mrr-plan', 'Plano MRR e2e', 100, 600, 30, false)
           on conflict (slug) do update set monthly_price = 100, yearly_price = 600, is_active = false returning id`,
        )
      ).rows[0] as { id: string };
      const sub = (tenant: string) => before.find((row) => row.tenant_id === tenant)!;

      await query("update public.subscriptions set plan_id = $2, status = 'past_due', billing_cycle = 'monthly' where tenant_id = $1", [tid, planPrices.id]);
      await query("update public.subscriptions set plan_id = $2, status = 'trialing' where tenant_id = $1", [otherTid, planPrices.id]);
      await query("delete from public.trial_records where tenant_id = any($1::uuid[])", [[tid, otherTid]]);
      await query("insert into public.trial_records (tenant_id, started_at, ends_at, status) values ($1, now() - interval '27 days', now() + interval '3 days', 'active')", [otherTid]);
      const invoice = async (status: string, amount: number, extra: { due: string; paid?: string; failed?: string; reason?: string }) => {
        const row = await query(
          `insert into public.billing_invoices (tenant_id, subscription_id, gateway, plan_id, plan_name_snapshot, amount, billing_cycle, status, period_start, period_end, due_at, paid_at, failed_at, failure_reason)
           values ($1, $2, 'asaas', $3, 'Plano e2e', $4, 'monthly', $5, now() - interval '40 days', now() - interval '10 days', $6::timestamptz, $7::timestamptz, $8::timestamptz, $9) returning id`,
          [tid, sub(tid).id, planPrices.id, amount, status, extra.due, extra.paid ?? null, extra.failed ?? null, extra.reason ?? null],
        );
        invoiceIds.push(row.rows[0].id as string);
      };
      await invoice("PENDING", 123.45, { due: new Date(Date.now() - 10 * 86_400_000).toISOString() });
      await invoice("FAILED", 49.9, { due: new Date(Date.now() - 3 * 86_400_000).toISOString(), failed: new Date(Date.now() - 2 * 86_400_000).toISOString(), reason: "cartão recusado" });
      const connect = async (tenant: string, channel: string, status: string, sync: string, error: string | null) => {
        const existing = (
          await query("select id, status, sync_status, last_sync_error_code from public.sales_channel_connections where tenant_id = $1 and channel = $2", [tenant, channel])
        ).rows[0] as { id: string; status: string; sync_status: string; last_sync_error_code: string | null } | undefined;
        if (existing) {
          connectionsBefore.push(existing);
          await query("update public.sales_channel_connections set status = $2, sync_status = $3, last_sync_error_code = $4 where id = $1", [existing.id, status, sync, error]);
          return;
        }
        const row = await query(
          `insert into public.sales_channel_connections (tenant_id, channel, status, external_account_id, sync_status, last_sync_error_code)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [tenant, channel, status, `e2e-${channel}-${tenant.slice(0, 8)}-${Date.now()}`, sync, error],
        );
        connectionIds.push(row.rows[0].id as string);
      };
      await connect(tid, "shopee", "needs_reconnection", "never", null);
      await connect(otherTid, "mercadolivre", "connected", "failed", "RATE_LIMITED");

      platformAdminTouched = true;
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);

      return { managerId, tid, otherTid, planId: planPrices.id, restore };
    } catch (error) {
      await restore().catch(() => undefined);
      throw error;
    }
  }

  async function press(target: ReturnType<Page["locator"]>, touch: boolean) {
    if (touch) await target.tap();
    else await target.click();
  }

  test("atenção por urgência com link direto e indicadores que batem com o banco", async ({ page }, info) => {
    test.setTimeout(240_000);
    const touch = Boolean(info.project.use.hasTouch);
    const errors = watchErrors(page);
    await login(page, MANAGER_EMAIL());
    const s = await seed();
    try {
      await page.goto("/master");
      const main = page.getByRole("main");

      // Grupos na ordem de urgência: vencida, pagamento falho, canal, trial que acaba.
      const groups = main.locator('[data-testid^="master-attention-"]:not([data-testid$="-count"]):not([data-testid$="-item"]):not([data-testid$="-empty"])');
      expect(await groups.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")))).toEqual([
        "master-attention-overdue",
        "master-attention-failed",
        "master-attention-channels",
        "master-attention-trials",
      ]);

      const overdue = main.getByTestId("master-attention-overdue");
      await expect(overdue.getByTestId("master-attention-overdue-count")).toHaveText("1");
      expect(await textOf(overdue)).toMatch(/10 dias de atraso/);
      // A dívida em aberto soma a fatura pendente (R$ 123,45) e a cobrança que falhou (R$ 49,90): R$ 173,35.
      expect(await textOf(overdue)).toContain(BRL(17335));
      const failed = main.getByTestId("master-attention-failed");
      expect(await textOf(failed)).toContain(BRL(4990));
      const channels = main.getByTestId("master-attention-channels");
      await expect(channels.getByTestId("master-attention-item")).toHaveCount(2);
      expect(await textOf(channels)).toContain("Shopee");
      expect(await textOf(channels)).toContain("Mercado Livre");
      const trials = main.getByTestId("master-attention-trials");
      expect(await textOf(trials)).toMatch(/faltam [23] dias/);

      // Cada item vai direto à loja certa (com o caminho de volta para a origem).
      const overdueLink = overdue.getByTestId("master-attention-item").first();
      await expect(overdueLink).toHaveAttribute("href", new RegExp(`/master/lojas/${s.tid}\\?voltar=`));
      await expect(trials.getByTestId("master-attention-item").first()).toHaveAttribute("href", new RegExp(`/master/lojas/${s.otherTid}\\?voltar=`));
      await press(overdueLink, touch);
      await expect(page).toHaveURL(new RegExp(`/master/lojas/${s.tid}\\?voltar=`));
      await press(page.getByRole("main").getByTestId("master-tenant-back"), touch);
      await expect(page).toHaveURL(/\/master\/lojas\?assinatura=past_due/);

      // Indicadores contra SQL independente do código da tela.
      await page.goto("/master");
      const expected = (
        await query(
          `select
             (select count(*)::int from public.tenants where status = 'active') as active_tenants,
             (select coalesce(sum(case when s.billing_cycle = 'yearly' then round(p.yearly_price * 100 / 12) else round(p.monthly_price * 100) end), 0)::bigint
                from public.subscriptions s join public.plans p on p.id = s.plan_id
               where s.status = 'active' and (case when s.billing_cycle = 'yearly' then p.yearly_price else p.monthly_price end) is not null) as mrr`,
        )
      ).rows[0] as { active_tenants: number; mrr: string };
      const indicators = page.getByRole("main");
      await expect(indicators.getByTestId("master-indicator-active-tenants")).toContainText(String(expected.active_tenants));
      expect(await textOf(indicators.getByTestId("master-indicator-mrr"))).toContain(BRL(Number(expected.mrr)));
      // Sem histórico no banco, a tela diz "sem dado" em vez de inventar variação, e mostra a fonte de cada número.
      expect(await textOf(indicators.getByTestId("master-indicator-mrr"))).toMatch(/sem dado/i);
      await indicators.getByTestId("master-indicator-sources").locator("summary").click();
      expect(await textOf(indicators.getByTestId("master-indicator-sources"))).toMatch(/Assinaturas ativas com preço no plano.*Atrasadas ficam fora/);

      // Segunda assinatura ativa muda o MRR na mesma conta (anual conta 1/12).
      await query("update public.subscriptions set status = 'active', billing_cycle = 'monthly' where tenant_id = $1", [s.tid]);
      await query("update public.subscriptions set status = 'active', billing_cycle = 'yearly' where tenant_id = $1", [s.otherTid]);
      const mrrAfter = Number(
        (
          await query(
            `select coalesce(sum(case when s.billing_cycle = 'yearly' then round(p.yearly_price * 100 / 12) else round(p.monthly_price * 100) end), 0)::bigint as mrr
               from public.subscriptions s join public.plans p on p.id = s.plan_id
              where s.status = 'active' and (case when s.billing_cycle = 'yearly' then p.yearly_price else p.monthly_price end) is not null`,
          )
        ).rows[0].mrr,
      );
      await page.reload();
      expect(await textOf(page.getByRole("main").getByTestId("master-indicator-mrr"))).toContain(BRL(mrrAfter));
      // A loja A deixou de estar vencida e a B deixou de ser trial: some da atenção.
      await expect(page.getByRole("main").getByTestId("master-attention-overdue")).toHaveCount(0);
      await expect(page.getByRole("main").getByTestId("master-attention-trials")).toHaveCount(0);
      await visual(page, info, "master-visao-geral");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      await s.restore();
    }
  });

  test("lojas: filtros, ordem por MRR, estado preservado ao voltar e detalhe com histórico e confirmação", async ({ page }, info) => {
    test.setTimeout(240_000);
    const touch = Boolean(info.project.use.hasTouch);
    const errors = watchErrors(page);
    await login(page, MANAGER_EMAIL());
    const s = await seed();
    try {
      // Duas assinaturas ativas, uma mensal (R$ 100) e uma anual (R$ 600 / 12 = R$ 50), para a ordem por MRR.
      await query("update public.subscriptions set status = 'active', billing_cycle = 'monthly' where tenant_id = $1", [s.tid]);
      await query("update public.subscriptions set status = 'active', billing_cycle = 'yearly' where tenant_id = $1", [s.otherTid]);
      await page.goto(`/master/lojas?ordem=mrr&plano=${s.planId}&assinatura=active`);
      const main = page.getByRole("main");
      await expect(main.getByTestId("master-tenant-row").first()).toBeVisible();

      const rowFor = (id: string) => main.getByTestId("master-tenant-row").filter({ has: page.locator(`a[href*="${id}"]`) });
      const order = await main.getByTestId("master-tenant-row").evaluateAll((rows, ids) => rows.map((row) => ids.findIndex((id) => row.innerHTML.includes(id))), [s.tid, s.otherTid]);
      expect(order.indexOf(0), "loja A (R$ 100) aparece").toBeGreaterThanOrEqual(0);
      expect(order.indexOf(1), "loja B (R$ 50) aparece").toBeGreaterThanOrEqual(0);
      expect(order.indexOf(0), "maior MRR primeiro").toBeLessThan(order.indexOf(1));
      expect(await textOf(rowFor(s.tid).getByTestId("master-row-mrr").filter({ visible: true }))).toContain(BRL(10000));
      expect(await textOf(rowFor(s.otherTid).getByTestId("master-row-mrr").filter({ visible: true }))).toContain(BRL(5000));

      // O MRR mostrado por linha bate com o banco, na ordem exata.
      const dbOrder = (
        await query(
          `select s.tenant_id from public.subscriptions s join public.plans p on p.id = s.plan_id
            where s.status = 'active' and s.plan_id = $1 order by (case when s.billing_cycle = 'yearly' then round(p.yearly_price * 100 / 12) else round(p.monthly_price * 100) end) desc nulls last`,
          [s.planId],
        )
      ).rows.map((row) => row.tenant_id as string);
      expect(dbOrder.indexOf(s.tid)).toBeLessThan(dbOrder.indexOf(s.otherTid));

      // Busca + filtro + ordem: a URL carrega tudo, e voltar do detalhe devolve a mesma lista com foco na loja.
      await main.getByLabel("Buscar", { exact: true }).fill(slug);
      await press(main.getByTestId("master-search-submit"), touch);
      await expect(page).toHaveURL(new RegExp(`ordem=mrr.*q=${slug}|q=${slug}.*ordem=mrr`));
      const listUrl = page.url();
      await press(rowFor(s.tid).getByTestId("master-row-open"), touch);
      await expect(page).toHaveURL(new RegExp(`/master/lojas/${s.tid}\\?voltar=`));

      // Detalhe: cobranças (só MASTER), canais e histórico; ação sensível pede confirmação e fica na auditoria.
      const detail = page.getByRole("main");
      await expect(detail.getByTestId("master-tenant-billing")).toBeVisible();
      expect(await textOf(detail.getByTestId("master-tenant-mrr"))).toContain(BRL(10000));
      await expect(detail.getByTestId("master-tenant-channels")).toContainText("Shopee");
      await expect(detail.getByTestId("master-tenant-history")).toBeVisible();
      const historyBefore = await detail.getByTestId("master-tenant-history-item").count();

      const statusBefore = (await query("select status from public.tenants where id = $1", [s.tid])).rows[0].status as string;
      const verb = statusBefore === "pending" ? "Ativar" : statusBefore === "suspended" ? "Reativar" : "Suspender";
      const nextStatus = statusBefore === "active" ? "suspended" : "active";
      await press(detail.getByRole("button", { name: new RegExp(verb) }), touch);
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await press(dialog.getByRole("button", { name: "Cancelar" }), touch);
      await expect(dialog).toBeHidden();
      expect((await query("select status from public.tenants where id = $1", [s.tid])).rows[0].status, "cancelar não muda nada").toBe(statusBefore);
      try {
        await press(detail.getByRole("button", { name: new RegExp(verb) }), touch);
        await press(page.getByRole("dialog").getByRole("button", { name: verb, exact: true }), touch);
        await expect.poll(async () => (await query("select status from public.tenants where id = $1", [s.tid])).rows[0].status).toBe(nextStatus);
        await page.reload();
        await expect(page.getByRole("main").getByTestId("master-tenant-history-item")).toHaveCount(Math.min(10, historyBefore + 1));
        await expect(page.getByRole("main").getByTestId("master-tenant-history-item").first()).toContainText(/Status da loja alterado|Loja suspensa/);
        expect((await query("select count(*)::int as n from public.audit_logs where tenant_id = $1 and action in ('TENANT_STATUS_CHANGED','TENANT_SUSPENDED')", [s.tid])).rows[0].n).toBeGreaterThan(0);
      } finally {
        await query("update public.tenants set status = $2 where id = $1", [s.tid, statusBefore], s.managerId);
      }

      await page.goto(listUrl);
      await expect(main.getByLabel("Buscar", { exact: true })).toHaveValue(slug);
      await visual(page, info, "master-lojas");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      await s.restore();
    }
  });

  test("SUPPORT_AGENT não recebe nenhum valor em dinheiro; lojista e visitante ficam fora do MASTER", async ({ page, browser }) => {
    test.setTimeout(240_000);
    const errors = watchErrors(page);
    await login(page, MANAGER_EMAIL());
    const s = await seed();
    try {
      await query("update public.subscriptions set status = 'active', billing_cycle = 'monthly' where tenant_id = $1", [s.tid]);
      await query("update public.platform_admins set role = 'SUPPORT_AGENT' where user_id = $1", [s.managerId]);
      await page.goto("/master");
      const main = page.getByRole("main");
      await expect(main.getByTestId("master-indicator-money-restricted")).toBeVisible();
      await expect(main.getByTestId("master-indicator-mrr")).toHaveCount(0);
      await expect(main.getByTestId("master-indicator-received")).toHaveCount(0);
      await expect(main.getByTestId("master-attention-failed")).toHaveCount(0);

      // Nem no HTML: nenhum dos valores de cobrança semeados (fatura aberta, cobrança falha, dívida somada, MRR da loja) sai do servidor
      // para o suporte. O preço de tabela do plano já era visível ao suporte (cartão da assinatura e troca de plano) e segue assim.
      for (const path of ["/master", `/master/lojas?ordem=mrr`, `/master/lojas/${s.tid}`]) {
        const html = await (await page.request.get(path)).text();
        for (const amount of ["123,45", "49,90", "173,35", "MRR desta loja", "Cobranças da assinatura"]) expect(html, `${path} não deve conter ${amount}`).not.toContain(amount);
      }
      await page.goto("/master/lojas");
      await expect(main.getByTestId("master-row-mrr")).toHaveCount(0);
      await expect(main.getByTestId("master-tenant-row").first()).toBeVisible();
      await page.goto(`/master/lojas/${s.tid}`);
      await expect(page.getByRole("main").getByTestId("master-tenant-billing")).toHaveCount(0);
      await expect(page.getByRole("main").getByTestId("master-tenant-history")).toBeVisible();

      // Lojista (OWNER, não é administrador da plataforma): volta para o painel dele.
      const ownerContext = await browser.newContext();
      const ownerPage = await ownerContext.newPage();
      try {
        await login(ownerPage);
        for (const path of ["/master", "/master/lojas", `/master/lojas/${s.tid}`, "/master/trials"]) {
          await ownerPage.goto(path);
          await expect(ownerPage, `${path} não abre para o lojista`).toHaveURL(/\/painel/);
        }
      } finally {
        await ownerContext.close();
      }
      // Visitante sem sessão: vai para o login.
      const guestContext = await browser.newContext();
      const guestPage = await guestContext.newPage();
      try {
        await guestPage.goto("/master");
        await expect(guestPage).toHaveURL(/\/login/);
      } finally {
        await guestContext.close();
      }
      expect(errors.filter((message) => !message.startsWith("HTTP 3"))).toEqual([]);
    } finally {
      await s.restore();
    }
  });

  test("axe AA na visão geral, na lista e no detalhe (tema escuro e claro)", async ({ page }, info: TestInfo) => {
    test.setTimeout(240_000);
    await login(page, MANAGER_EMAIL());
    const s = await seed();
    try {
      const found: string[] = [];
      for (const scheme of ["dark", "light"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        for (const path of ["/master", "/master/lojas?ordem=mrr", `/master/lojas/${s.tid}`]) {
          await page.goto(path);
          await page.reload();
          await page.waitForLoadState("networkidle");
          await expect(page.getByRole("main")).toBeVisible();
          await settleColorTransitions(page);
          const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
          for (const v of results.violations) found.push(`${scheme} ${path}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
          if (scheme === "dark" && path === "/master") await visual(page, info, "master-visao-geral-axe");
        }
      }
      expect(found).toEqual([]);
    } finally {
      await s.restore();
    }
  });
});
