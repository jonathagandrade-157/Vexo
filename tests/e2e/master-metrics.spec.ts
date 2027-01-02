import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { login, otherSlug, query, slug, visual, watchErrors } from "./local-commerce";

/**
 * JON-266 G + K4 — painel de métricas do MASTER e saúde das lojas (Supabase local descartável).
 *
 * Aceite: os números batem com SQL independente do código; filtros vivem na URL (link compartilhável); o clique num gráfico vira
 * filtro cruzado com a pílula "Filtro: X ×" e o "Limpar filtros"; cada gráfico exporta CSV com o recorte; só MASTER abre
 * (suporte volta para a visão geral, lojista e visitante ficam de fora, o CSV responde 404); a nota de saúde aparece na lista
 * de lojas (com filtro) e no bloco "Lojas em risco" da visão geral, também para o suporte, sem nenhum valor em dinheiro;
 * axe AA nos temas escuro e claro; sem rolagem horizontal da página. Todo estado alterado volta ao que era no `finally`.
 */
test.describe("MASTER: painel de métricas e saúde das lojas (JON-266 G + K4)", () => {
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
   * Cenário sintético em cima das duas lojas do e2e: as duas com assinatura ativa no plano de teste (A mensal R$ 100, B anual
   * R$ 600 = R$ 50/mês), uma fatura paga de R$ 100 agora, um pedido pago do Mercado Livre (R$ 250) na loja A e outro da Shopee
   * (R$ 90) na loja B, ambos agora. O MANAGER vira MASTER da plataforma.
   */
  async function seed(): Promise<Scenario> {
    const manager = MANAGER_EMAIL();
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
    const invoiceIds: string[] = [];
    const orderIds: string[] = [];
    const connectionIds: string[] = [];
    const connectionsBefore: Array<{ id: string; status: string; sync_status: string; last_sync_error_code: string | null }> = [];
    let platformAdminTouched = false;

    const restore = async () => {
      const failures: unknown[] = [];
      const step = async (run: () => Promise<unknown>) => {
        try {
          await run();
        } catch (error) {
          failures.push(error);
        }
      };
      await step(() => query("delete from public.sales_channel_orders where id = any($1::uuid[])", [orderIds]));
      await step(() => query("delete from public.sales_channel_connections where id = any($1::uuid[])", [connectionIds]));
      for (const row of connectionsBefore) {
        await step(() => query("update public.sales_channel_connections set status = $2, sync_status = $3, last_sync_error_code = $4 where id = $1", [row.id, row.status, row.sync_status, row.last_sync_error_code]));
      }
      await step(() => query("delete from public.billing_invoices where id = any($1::uuid[])", [invoiceIds]));
      for (const row of before) {
        await step(() => query("update public.subscriptions set status = $2, billing_cycle = $3, plan_id = $4, trial_end = $5 where id = $1", [row.id, row.status, row.billing_cycle, row.plan_id, row.trial_end]));
      }
      if (platformAdminTouched) await step(() => query("delete from public.platform_admins where user_id = $1", [managerId]));
      if (failures.length > 0) throw new Error(`Cenário de métricas não foi desfeito por completo (${failures.length} passo(s)): ${String(failures[0])}`);
    };

    try {
      const plan = (
        await query(
          `insert into public.plans (slug, name, monthly_price, yearly_price, trial_days, is_active) values ('e2e-mrr-plan', 'Plano MRR e2e', 100, 600, 30, false)
           on conflict (slug) do update set monthly_price = 100, yearly_price = 600, is_active = false returning id`,
        )
      ).rows[0] as { id: string };
      const sub = (tenant: string) => before.find((row) => row.tenant_id === tenant)!;
      await query("update public.subscriptions set plan_id = $2, status = 'active', billing_cycle = 'monthly' where tenant_id = $1", [tid, plan.id]);
      await query("update public.subscriptions set plan_id = $2, status = 'active', billing_cycle = 'yearly' where tenant_id = $1", [otherTid, plan.id]);

      const paid = await query(
        `insert into public.billing_invoices (tenant_id, subscription_id, gateway, plan_id, plan_name_snapshot, amount, billing_cycle, status, period_start, period_end, due_at, paid_at)
         values ($1, $2, 'asaas', $3, 'Plano MRR e2e', 100, 'monthly', 'PAID', now() - interval '1 day', now() + interval '29 days', now(), now()) returning id`,
        [tid, sub(tid).id, plan.id],
      );
      invoiceIds.push(paid.rows[0].id as string);

      const connect = async (tenant: string, channel: string) => {
        const existing = (await query("select id, status, sync_status, last_sync_error_code from public.sales_channel_connections where tenant_id = $1 and channel = $2", [tenant, channel])).rows[0] as
          | { id: string; status: string; sync_status: string; last_sync_error_code: string | null }
          | undefined;
        if (existing) {
          connectionsBefore.push(existing);
          await query("update public.sales_channel_connections set status = 'connected', sync_status = 'succeeded', last_sync_error_code = null where id = $1", [existing.id]);
          return { id: existing.id, account: (await query("select external_account_id from public.sales_channel_connections where id = $1", [existing.id])).rows[0].external_account_id as string };
        }
        const account = `e2e-${channel}-${tenant.slice(0, 8)}-${Date.now()}`;
        const row = await query(
          `insert into public.sales_channel_connections (tenant_id, channel, status, external_account_id, sync_status) values ($1, $2, 'connected', $3, 'succeeded') returning id`,
          [tenant, channel, account],
        );
        connectionIds.push(row.rows[0].id as string);
        return { id: row.rows[0].id as string, account };
      };
      const order = async (tenant: string, channel: string, amount: number) => {
        const connection = await connect(tenant, channel);
        const row = await query(
          `insert into public.sales_channel_orders (tenant_id, connection_id, channel, external_account_id, external_order_id, external_status, vexo_status, currency, total_amount, paid_amount, ordered_at)
           values ($1, $2, $3, $4, $5, 'paid', 'PAID', 'BRL', $6, $6, now()) returning id`,
          [tenant, connection.id, channel, connection.account, `e2e-metrics-${channel}-${Date.now()}`, amount],
        );
        orderIds.push(row.rows[0].id as string);
      };
      await order(tid, "mercadolivre", 250);
      await order(otherTid, "shopee", 90);

      platformAdminTouched = true;
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
      return { managerId, tid, otherTid, planId: plan.id, restore };
    } catch (error) {
      await restore().catch(() => undefined);
      throw error;
    }
  }

  const sqlMrr = async () =>
    Number(
      (
        await query(
          `select coalesce(sum(case when s.billing_cycle = 'yearly' then round(p.yearly_price * 100 / 12) else round(p.monthly_price * 100) end), 0)::bigint as mrr
             from public.subscriptions s join public.plans p on p.id = s.plan_id
            where s.status = 'active' and (case when s.billing_cycle = 'yearly' then p.yearly_price else p.monthly_price end) is not null`,
        )
      ).rows[0].mrr,
    );

  /** GMV dos últimos 30 dias (site + marketplace), com a mesma definição de "venda" do painel, escrito à parte em SQL. */
  const sqlGmv = async (channel?: string) => {
    const row = (
      await query(
        `select coalesce(sum(amount), 0)::bigint as cents, count(*)::int as orders from (
           select round(total * 100) as amount, 'site' as channel from public.orders where status in ('PAID','PREPARING','SHIPPED','DELIVERED') and created_at >= now() - interval '30 days'
           union all
           select round(coalesce(paid_amount, total_amount) * 100), channel from public.sales_channel_orders
            where vexo_status in ('PAID','PREPARING','SHIPPED','DELIVERED') and (currency is null or currency = 'BRL') and coalesce(external_closed_at, ordered_at) >= now() - interval '30 days'
         ) t where ($1::text is null or channel = $1)`,
        [channel ?? null],
      )
    ).rows[0] as { cents: string; orders: number };
    return { cents: Number(row.cents), orders: row.orders };
  };

  async function press(target: ReturnType<Page["locator"]>, touch: boolean) {
    if (touch) await target.tap();
    else await target.click();
  }

  test("MASTER abre o painel pelo botão e os números batem com o banco", async ({ page }, info) => {
    test.setTimeout(240_000);
    const touch = Boolean(info.project.use.hasTouch);
    const errors = watchErrors(page);
    await login(page, MANAGER_EMAIL());
    const s = await seed();
    try {
      await page.goto("/master");
      await press(page.getByRole("main").getByTestId("open-metrics"), touch);
      await expect(page).toHaveURL(/\/master\/metricas$/);
      const main = page.getByRole("main");
      await expect(main.getByTestId("metrics-dashboard")).toBeVisible();

      expect(await textOf(main.getByTestId("kpi-mrr-value"))).toBe(BRL(await sqlMrr()));
      expect(await textOf(main.getByTestId("kpi-arr-value"))).toBe(BRL((await sqlMrr()) * 12));
      // Conversão do trial: um número em % ou "Sem dado", nunca vazio.
      expect(await textOf(main.getByTestId("kpi-trial-conversion-value"))).toMatch(/^(\d+(,\d+)?%|Sem dado)$/);
      // A fatura paga de R$ 100 caiu hoje: entra no recebido do período (pode haver mais faturas de outros cenários, nunca menos).
      const received = Number(
        (await query("select coalesce(sum(round(amount * 100)), 0)::bigint as cents from public.billing_invoices where status = 'PAID' and paid_at >= now() - interval '30 days'")).rows[0].cents,
      );
      expect(received).toBeGreaterThanOrEqual(10000);
      expect(await textOf(main.getByTestId("kpi-received-value"))).toBe(BRL(received));
      const gmv = await sqlGmv();
      expect(gmv.cents).toBeGreaterThanOrEqual(34000);
      expect(await textOf(main.getByTestId("kpi-gmv-value"))).toBe(BRL(gmv.cents));
      expect((await textOf(main.getByTestId("kpi-orders-value"))).trim()).toBe(String(gmv.orders));

      // Cada número mostra a fonte; cada gráfico tem tabela, CSV e fórmula.
      await expect(main.getByTestId("kpi-mrr-source")).toContainText("Fonte:");
      await expect(main.getByTestId("chart-export").first()).toBeVisible();
      const toggle = main.getByTestId("chart-table-toggle").first();
      await toggle.locator("summary").click();
      await expect(toggle.locator("table")).toBeVisible();
      await expect(main.getByTestId("chart-source").first()).toBeAttached();

      // O que ainda não dá para medir aparece dito, não como zero.
      await expect(main.getByTestId("metrics-unavailable")).toContainText("balcão");
      await expect(main.getByTestId("metrics-scope-note")).toContainText("comparado com");

      await visual(page, info, "master-metricas");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      await s.restore();
    }
  });

  test("filtros na URL, filtro cruzado com pílula, link compartilhável e limpar", async ({ page }, info) => {
    test.setTimeout(240_000);
    const touch = Boolean(info.project.use.hasTouch);
    const errors = watchErrors(page);
    await login(page, MANAGER_EMAIL());
    const s = await seed();
    try {
      // Canal pela URL: o GMV é só o do Mercado Livre e a pílula aparece.
      await page.goto("/master/metricas?periodo=30d&canal=mercadolivre");
      const main = page.getByRole("main");
      const ml = await sqlGmv("mercadolivre");
      expect(ml.cents).toBeGreaterThanOrEqual(25000);
      expect(await textOf(main.getByTestId("kpi-gmv-value"))).toBe(BRL(ml.cents));
      await expect(main.getByTestId("filter-pills").getByTestId("filter-pill")).toHaveCount(1);
      await expect(main.getByTestId("filter-pill")).toContainText("Mercado Livre");
      await visual(page, info, "master-metricas-com-filtro");

      // O mesmo link, aberto de novo, mostra o mesmo recorte (compartilhável).
      const shared = page.url();
      await page.goto("about:blank");
      await page.goto(shared);
      await expect(page.getByRole("main").getByTestId("filter-pill")).toContainText("Mercado Livre");
      expect(await textOf(page.getByRole("main").getByTestId("kpi-gmv-value"))).toBe(BRL(ml.cents));

      // Tirar o filtro pela pílula volta ao total.
      await press(page.getByRole("main").getByTestId("filter-pill"), touch);
      await expect(page).not.toHaveURL(/canal=/);
      await expect(page.getByRole("main").getByTestId("filter-pill")).toHaveCount(0);
      expect(await textOf(page.getByRole("main").getByTestId("kpi-gmv-value"))).toBe(BRL((await sqlGmv()).cents));

      // Filtro cruzado: clicar numa loja do "Top 10" filtra o painel inteiro por ela.
      await page.goto("/master/metricas?periodo=30d");
      const top = page.getByRole("main").getByTestId("chart-top-stores").getByTestId("chart-hbar-link");
      await expect(top.first()).toBeVisible();
      await press(top.first(), touch);
      await expect(page).toHaveURL(/loja=[0-9a-f-]{36}/);
      await expect(page.getByRole("main").getByTestId("filter-pill")).toHaveCount(1);
      const storeId = new URL(page.url()).searchParams.get("loja")!;
      const storeGmv = Number(
        (
          await query(
            `select coalesce(sum(amount), 0)::bigint as cents from (
               select round(total * 100) as amount from public.orders where tenant_id = $1 and status in ('PAID','PREPARING','SHIPPED','DELIVERED') and created_at >= now() - interval '30 days'
               union all
               select round(coalesce(paid_amount, total_amount) * 100) from public.sales_channel_orders
                where tenant_id = $1 and vexo_status in ('PAID','PREPARING','SHIPPED','DELIVERED') and (currency is null or currency = 'BRL') and coalesce(external_closed_at, ordered_at) >= now() - interval '30 days'
             ) t`,
            [storeId],
          )
        ).rows[0].cents,
      );
      expect(await textOf(page.getByRole("main").getByTestId("kpi-gmv-value"))).toBe(BRL(storeGmv));
      await page.evaluate(() => window.scrollTo(0, 0));
      await visual(page, info, "master-metricas-filtro-cruzado");

      // "Limpar filtros" zera tudo e volta ao período padrão.
      await press(page.getByRole("main").getByTestId("filter-clear"), touch);
      await expect(page).toHaveURL(/\/master\/metricas(\?periodo=30d)?$/);
      await expect(page.getByRole("main").getByTestId("filter-pill")).toHaveCount(0);

      // Valores inválidos na URL nunca quebram a tela: caem no padrão e avisam quando é o período personalizado.
      await page.goto("/master/metricas?periodo=custom&de=2026-13-45&ate=ontem&plano=nao-e-uuid&canal=tv");
      await expect(page.getByRole("main").getByTestId("metrics-dashboard")).toBeVisible();
      await expect(page.getByRole("main").getByTestId("metrics-notice")).toBeVisible();
      await expect(page.getByRole("main").getByTestId("filter-pill")).toHaveCount(0);
      expect(errors.filter((message) => !message.startsWith("HTTP 3"))).toEqual([]);
    } finally {
      await s.restore();
    }
  });

  test("CSV por gráfico, com o recorte da URL; acesso negado a suporte, lojista e visitante", async ({ page, browser }) => {
    test.setTimeout(240_000);
    await login(page, MANAGER_EMAIL());
    const s = await seed();
    try {
      await page.goto("/master/metricas?periodo=30d&canal=shopee");
      const href = await page.getByRole("main").getByTestId("chart-export").first().getAttribute("href");
      expect(href).toContain("/master/metricas/exportar?");
      expect(href).toContain("grafico=");
      expect(href).toContain("canal=shopee");

      const response = await page.request.get("/master/metricas/exportar?grafico=gmv_canal&periodo=30d&canal=shopee");
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("text/csv");
      expect(response.headers()["content-disposition"]).toContain("attachment");
      const csv = await response.text();
      expect(csv.startsWith("\uFEFF")).toBe(true);
      expect(csv).toContain(";");
      // O recorte vale no arquivo: só a Shopee aparece, nunca o Mercado Livre.
      expect(csv).toContain("Shopee");
      expect(csv).not.toContain("Mercado Livre");

      expect((await page.request.get("/master/metricas/exportar?grafico=nao_existe")).status()).toBe(400);
      expect((await page.request.get("/master/metricas/exportar")).status()).toBe(400);

      // Suporte: o painel e o CSV não existem para ele; a visão geral não oferece o botão nem o link.
      await query("update public.platform_admins set role = 'SUPPORT_AGENT' where user_id = $1", [s.managerId]);
      await page.goto("/master/metricas");
      await expect(page).toHaveURL(/\/master$/);
      expect((await page.request.get("/master/metricas/exportar?grafico=mrr")).status()).toBe(404);
      const overview = await (await page.request.get("/master")).text();
      expect(overview).not.toContain("/master/metricas");
      expect(overview).not.toContain("Abrir painel de métricas");

      // Lojista (não é administrador da plataforma) e visitante.
      const ownerContext = await browser.newContext();
      const ownerPage = await ownerContext.newPage();
      try {
        await login(ownerPage);
        await ownerPage.goto("/master/metricas");
        await expect(ownerPage).toHaveURL(/\/painel/);
        expect((await ownerPage.request.get("/master/metricas/exportar?grafico=mrr")).status()).toBe(404);
      } finally {
        await ownerContext.close();
      }
      const guestContext = await browser.newContext();
      const guestPage = await guestContext.newPage();
      try {
        await guestPage.goto("/master/metricas");
        await expect(guestPage).toHaveURL(/\/login/);
        const guestCsv = await guestPage.request.get("/master/metricas/exportar?grafico=mrr");
        expect(guestCsv.headers()["content-type"] ?? "").not.toContain("text/csv");
      } finally {
        await guestContext.close();
      }
    } finally {
      await s.restore();
    }
  });

  test("saúde: coluna e filtro na lista de lojas, bloco 'Lojas em risco' e suporte sem dinheiro", async ({ page }, info) => {
    test.setTimeout(240_000);
    const touch = Boolean(info.project.use.hasTouch);
    const errors = watchErrors(page);
    await login(page, MANAGER_EMAIL());
    const s = await seed();
    try {
      await page.goto("/master/lojas");
      const main = page.getByRole("main");
      await expect(main.getByTestId("master-tenant-row").first()).toBeVisible();
      const bands = await main.getByTestId("master-row-health-band").evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-band")));
      expect(bands.length, "toda loja da página tem nota ou o aviso 'Sem dado'").toBeGreaterThan(0);
      for (const band of bands) expect(["healthy", "attention", "risk"]).toContain(band);
      await expect(main.getByTestId("master-row-health-reason").first()).toBeVisible();

      // O filtro por faixa só mostra lojas daquela faixa, e a contagem bate com a lista completa.
      const slugOf: Record<string, string> = { healthy: "saudavel", attention: "atencao", risk: "risco" };
      const present = [...new Set(bands)] as string[];
      for (const band of present) {
        await page.goto(`/master/lojas?saude=${slugOf[band]}`);
        // A lista filtrada pontua todas as lojas do filtro e chega por streaming: espera a primeira linha antes de ler.
        await expect(page.getByRole("main").getByTestId("master-tenant-row").first()).toBeVisible();
        const filtered = await page.getByRole("main").getByTestId("master-row-health-band").evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-band")));
        expect(filtered.length).toBeGreaterThan(0);
        expect(new Set(filtered)).toEqual(new Set([band]));
      }
      // Faixa inexistente na URL é ignorada (lista inteira).
      await page.goto("/master/lojas?saude=qualquer");
      await expect(page.getByRole("main").getByTestId("master-tenant-row").first()).toBeVisible();

      // Bloco da visão geral: a contagem é a da lista filtrada "em risco".
      await page.goto("/master");
      const block = page.getByRole("main").getByTestId("master-at-risk");
      await expect(block).toBeVisible();
      const count = Number((await textOf(block.getByTestId("master-at-risk-count"))).trim());
      await page.goto("/master/lojas?saude=risco");
      await expect(page.getByRole("main").getByText(/\d+ loja\(s\)/)).toBeVisible();
      const riskRows = await page.getByRole("main").getByTestId("master-row-health-band").count();
      expect(count).toBe(riskRows);
      await page.goto("/master");
      if (count > 0) {
        const item = page.getByRole("main").getByTestId("master-at-risk-item").first();
        await expect(item).toHaveAttribute("href", /\/master\/lojas\/[0-9a-f-]{36}\?voltar=/);
        await press(item, touch);
        await expect(page).toHaveURL(/\/master\/lojas\/[0-9a-f-]{36}\?voltar=%2Fmaster$/);
        await expect(page.getByRole("main").getByTestId("master-tenant-back")).toContainText("Visão geral");
      } else {
        await expect(block.getByTestId("master-at-risk-empty")).toBeVisible();
      }
      await visual(page, info, "master-lojas-em-risco");

      // Detalhe da loja: card "Saúde" com a nota e o porquê, sinal por sinal (os 7 sinais, cada um com o que tirou).
      await page.goto(`/master/lojas/${s.tid}`);
      const card = page.getByRole("main").getByTestId("master-tenant-health");
      await expect(card).toBeVisible();
      await expect(card.getByTestId("master-tenant-health-band")).toHaveAttribute("data-band", /^(healthy|attention|risk)$/);
      await expect(card.getByTestId("master-tenant-health-signals").locator("li")).toHaveCount(7);

      // Suporte vê nota, faixa e motivo, mas nenhum valor em dinheiro.
      await query("update public.platform_admins set role = 'SUPPORT_AGENT' where user_id = $1", [s.managerId]);
      await page.goto("/master");
      await expect(page.getByRole("main").getByTestId("master-at-risk")).toBeVisible();
      await page.goto("/master/lojas");
      await expect(page.getByRole("main").getByTestId("master-row-health-band").first()).toBeVisible();
      await expect(page.getByRole("main").getByTestId("master-row-mrr")).toHaveCount(0);
      await page.goto(`/master/lojas/${s.tid}`);
      await expect(page.getByRole("main").getByTestId("master-tenant-health")).toBeVisible();
      for (const path of ["/master", "/master/lojas", "/master/lojas?saude=risco"]) {
        const html = await (await page.request.get(path)).text();
        for (const amount of ["250,00", "90,00", "R$ 100,00", "R$ 150,00"]) expect(html, `${path} não deve conter ${amount} para o suporte`).not.toContain(amount);
      }
      // No detalhe o preço de tabela do plano já era visível ao suporte; o que nunca sai para ele são os valores de venda e cobrança.
      const detail = await (await page.request.get(`/master/lojas/${s.tid}`)).text();
      for (const amount of ["250,00", "90,00", "Cobranças da assinatura"]) expect(detail, `detalhe não deve conter ${amount} para o suporte`).not.toContain(amount);
      expect(errors.filter((message) => !message.startsWith("HTTP 3"))).toEqual([]);
    } finally {
      await s.restore();
    }
  });

  test("resposta do painel em até 1,5 s com 30 dias, e axe AA nos temas escuro e claro", async ({ page }, info: TestInfo) => {
    test.setTimeout(240_000);
    await login(page, MANAGER_EMAIL());
    const s = await seed();
    try {
      // Primeira chamada esquenta a rota (compilação do modo de desenvolvimento); a medida é a segunda.
      await page.request.get("/master/metricas?periodo=30d");
      const started = Date.now();
      const response = await page.request.get("/master/metricas?periodo=30d");
      const elapsed = Date.now() - started;
      expect(response.status()).toBe(200);
      console.log(`VEXO_METRICS_RESPONSE_MS:${elapsed}`);
      expect(elapsed, `resposta de ${elapsed} ms`).toBeLessThanOrEqual(1500);

      const found: string[] = [];
      for (const scheme of ["dark", "light"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        for (const path of ["/master/metricas?periodo=30d", "/master/metricas?periodo=30d&canal=mercadolivre", "/master/lojas?saude=risco", "/master"]) {
          await page.goto(path);
          await page.reload();
          await page.waitForLoadState("networkidle");
          await expect(page.getByRole("main")).toBeVisible();
          const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
          for (const v of results.violations) found.push(`${scheme} ${path}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
          if (path === "/master/metricas?periodo=30d") await visual(page, info, `master-metricas-${scheme}`);
        }
      }
      expect(found).toEqual([]);
    } finally {
      await s.restore();
    }
  });
});
