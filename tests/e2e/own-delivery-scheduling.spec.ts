import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { hydrated, login, masterSetPlanFeature, query, unique, visual } from "./local-commerce";

/**
 * F-1b — agendamento da entrega própria (dia e faixa de horário). Supabase local descartável, dados sintéticos, uma loja nova por
 * teste. Prova: o cliente dentro da área escolhe dia e faixa no checkout e o pedido mostra tudo (confirmação, mensagem do
 * WhatsApp, painel); faixa lotada e faixa que já passou ficam desabilitadas com o motivo escrito; formulário adulterado (faixa
 * lotada) é recusado pelo servidor e nenhum pedido nasce; sem escolher não envia; o lojista edita no painel (auditoria 'user',
 * teto da plataforma respeitado) e o MASTER na ficha da loja (motivo obrigatório, auditoria 'master', «ajustado pela
 * plataforma»); suporte só lê; tetos e padrões da plataforma só o MASTER grava; "master desliga → some"; axe AA; 360 px sem
 * rolagem lateral. Depende de supabase/migrations/20270102140000_own_delivery_zones.sql e own-delivery-scheduling.sql.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const FEATURE_NAME = "Agendamento da entrega própria";
const apiUrl = () => process.env.NEXT_PUBLIC_SUPABASE_URL!;

test.beforeEach(async () => {
  const applied = (await query("select count(*)::int as n from public.features where key = 'own_delivery_scheduling'")).rows[0].n as number;
  test.skip(applied === 0, "Rascunho supabase/migrations/20270102141000_own_delivery_scheduling.sql não aplicado.");
});

/** Dia em Brasília daqui a `n` dias ("YYYY-MM-DD"), calculado no banco para não depender do relógio do runner. */
async function brasiliaDay(n: number) {
  return (await query("select to_char((now() at time zone 'America/Sao_Paulo')::date + $1::int, 'YYYY-MM-DD') as d", [n])).rows[0].d as string;
}

async function createAccount(prefix: string) {
  const email = `${prefix}-${unique()}@example.test`;
  const created = await fetch(`${apiUrl()}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: process.env.SUPABASE_SECRET_KEY!, authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY!}`, "content-type": "application/json" },
    body: JSON.stringify({ email, password: process.env.E2E_OWNER_PASSWORD, email_confirm: true }),
  });
  expect(created.ok, "criar a conta descartável").toBe(true);
  return { email, userId: ((await created.json()) as { id: string }).id };
}

const SLOTS = [
  { id: "manha", start: "09:00", end: "12:00", capacity: 1 },
  { id: "tarde", start: "13:00", end: "18:00", capacity: null },
];

/** Loja com entrega própria (zona Centro), retirada, produto de R$ 120 e agendamento ligado (antecedência 0, 7 dias, todos os dias). */
async function createStore(options: { schedule?: boolean; slots?: unknown[] } = {}) {
  const owner = await createAccount("f1b-dono");
  const storeSlug = `f1b-${unique()}`;
  const tenant = (
    await query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
       values ('Loja Exemplo Sintética', $1, $2, 'active', now(), 'whatsapp', '11999999999') returning id`,
      [storeSlug, owner.userId],
    )
  ).rows[0].id as string;
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenant, owner.userId]);
  await query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenant]);
  await query("insert into public.shipping_settings (tenant_id, enabled) values ($1, true)", [tenant]);
  await query("insert into public.shipping_methods (tenant_id, type, name, price, estimated_days, status, sort_order) values ($1, 'own_delivery', 'Motoboy', 5, 3, 'active', 0)", [tenant]);
  await query("insert into public.shipping_methods (tenant_id, type, name, price, estimated_days, status, sort_order) values ($1, 'pickup', 'Retirar na loja', 0, null, 'active', 1)", [tenant]);
  await query(
    `insert into public.own_delivery_zones (tenant_id, name, price, estimated_days, min_order, free_above, zip_ranges, neighborhoods, active, sort_order)
     values ($1, 'Centro', 8.5, 1, null, null, '[{"from":1000000,"to":1999999}]'::jsonb, '{}', true, 0)`,
    [tenant],
  );
  if (options.schedule !== false) {
    await query("insert into public.own_delivery_schedule (tenant_id, enabled, lead_hours, max_days_ahead, weekdays, slots) values ($1, true, 0, 7, '{0,1,2,3,4,5,6}', $2::jsonb)", [tenant, JSON.stringify(options.slots ?? SLOTS)]);
  }
  const productSlug = `f1b-${unique()}`;
  const product = (await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Produto sintético', $2, 120, 'active') returning id", [tenant, productSlug])).rows[0].id as string;
  await query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, 50)", [tenant, product]);
  return { tenant, owner, slug: storeSlug, productSlug };
}

async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

async function addToCart(page: Page, storeSlug: string, productSlug: string) {
  await page.goto(`/loja/${storeSlug}/produto/${productSlug}`);
  const add = page.getByRole("main").getByRole("button", { name: /adicionar ao carrinho/i });
  await hydrated(add);
  await add.click();
  await expect(page.getByRole("main").getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
}

/** Abre o checkout com o carrinho já cheio, preenche o cliente e o endereço e escolhe o Motoboy (o seletor de dia aparece). */
async function openCheckoutWithMotoboy(page: Page, store: { slug: string; productSlug: string }) {
  await addToCart(page, store.slug, store.productSlug);
  await page.route("**/api/address/cep?*", (route) => route.fulfill({ json: { status: "not_found" } }));
  await page.goto(`/loja/${store.slug}/checkout`);
  await hydrated(page.getByLabel("Endereço", { exact: true }));
  await page.getByLabel("Nome completo", { exact: true }).fill("Cliente sintético");
  await page.getByLabel("E-mail", { exact: true }).fill(`buyer-${unique()}@example.test`);
  await page.getByLabel("Telefone / WhatsApp", { exact: true }).fill("11999999999");
  await page.getByLabel("CEP", { exact: true }).fill("01310100");
  const motoboy = page.getByRole("main").getByRole("radio", { name: /Motoboy/ });
  await expect(motoboy).toBeVisible();
  await motoboy.check();
  await page.getByLabel("Endereço", { exact: true }).fill("Rua Sintética");
  await page.getByLabel("Número", { exact: true }).fill("10");
  await page.getByLabel("Bairro", { exact: true }).fill("Centro");
  await page.getByLabel("Cidade", { exact: true }).fill("São Paulo");
  await page.getByLabel("Estado", { exact: true }).selectOption("SP");
  await page.locator('input[name="paymentPreference"][value="cash"]').check();
  return page.getByRole("main").getByTestId("delivery-schedule");
}

async function submit(page: Page) {
  await page.getByRole("main").getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
}

async function chooseSlot(page: Page, date: string, slot: RegExp) {
  const picker = page.getByRole("main").getByTestId("delivery-schedule");
  await picker.getByLabel("Dia", { exact: true }).selectOption(date);
  await picker.getByRole("radio", { name: slot }).check();
}

test.describe("agendamento da entrega própria", () => {
  test("cliente dentro da área escolhe dia e faixa; o pedido grava e mostra em todas as telas", async ({ page }, info) => {
    const store = await createStore();
    const tomorrow = await brasiliaDay(1);
    const picker = await openCheckoutWithMotoboy(page, store);
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId("delivery-schedule-slot")).toHaveCount(2);

    // Sem escolher a faixa o pedido não é enviado: o aviso diz o que falta e nada é criado.
    await picker.getByLabel("Dia", { exact: true }).selectOption(tomorrow);
    await submit(page);
    await expect(picker.getByTestId("delivery-schedule-error")).toHaveText("Escolha o dia e o horário da entrega.");
    expect((await query("select count(*)::int as n from public.orders where tenant_id = $1", [store.tenant])).rows[0].n).toBe(0);

    await visual(page, info, "checkout-agendamento");
    await noSideScroll(page);
    const axe = await new AxeBuilder({ page }).include("[data-testid=delivery-schedule]").withTags(TAGS).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);

    await chooseSlot(page, tomorrow, /13:00 às 18:00/);
    await submit(page);
    await expect(page.getByRole("main").getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();

    const order = (await query("select id, delivery_date::text as d, delivery_slot_id, delivery_slot_start::text as s, delivery_slot_end::text as e, shipping_address from public.orders where tenant_id = $1", [store.tenant])).rows;
    expect(order).toHaveLength(1);
    expect(order[0].d).toBe(tomorrow);
    expect(order[0].delivery_slot_id).toBe("tarde");
    expect(order[0].s).toBe("13:00:00");
    expect(order[0].e).toBe("18:00:00");
    // As chaves do agendamento saem do endereço congelado: ficam só nas colunas.
    expect(JSON.stringify(order[0].shipping_address)).not.toContain("scheduled");

    // Confirmação e acompanhamento (mesma página) mostram dia e faixa.
    const [y, m, d] = tomorrow.split("-");
    const shown = page.getByRole("main").getByTestId("order-delivery-schedule");
    await expect(shown).toContainText(`${d}/${m}/${y} · 13:00 às 18:00`);
    await visual(page, info, "pedido-agendado");
    await noSideScroll(page);

    // A mensagem do WhatsApp ao lojista leva a mesma linha.
    const wa = await page.getByRole("main").locator('a[href^="https://wa.me/"]').first().getAttribute("href");
    expect(decodeURIComponent(wa ?? "")).toContain(`Entrega agendada: `);
    expect(decodeURIComponent(wa ?? "")).toContain(`${d}/${m}/${y} · 13:00 às 18:00`);

    // Pedido no painel do lojista.
    await login(page, store.owner.email);
    await page.goto(`/painel/pedidos/${order[0].id}`);
    await expect(page.getByRole("main").getByTestId("order-delivery-schedule")).toContainText(`${d}/${m}/${y} · 13:00 às 18:00`);
    await visual(page, info, "painel-pedido-agendado");
    await noSideScroll(page);
  });

  test("faixa lotada e faixa que já passou ficam desabilitadas com o motivo; formulário adulterado com a faixa lotada é recusado e nenhum segundo pedido nasce", async ({ page }, info) => {
    const store = await createStore({ slots: [{ id: "cedo", start: "00:00", end: "00:01", capacity: null }, ...SLOTS] });
    const today = await brasiliaDay(0);
    const tomorrow = await brasiliaDay(1);

    // Primeiro pedido pega a única vaga da manhã de amanhã.
    let picker = await openCheckoutWithMotoboy(page, store);
    await chooseSlot(page, tomorrow, /09:00 às 12:00/);
    await submit(page);
    await expect(page.getByRole("main").getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();

    // Segundo cliente: a manhã de amanhã aparece lotada e desabilitada, com o motivo escrito.
    picker = await openCheckoutWithMotoboy(page, store);
    await picker.getByLabel("Dia", { exact: true }).selectOption(tomorrow);
    const full = picker.getByTestId("delivery-schedule-slot").filter({ hasText: "09:00 às 12:00" });
    await expect(full).toHaveAttribute("data-status", "full");
    await expect(full).toContainText("Horário lotado");
    await expect(full.getByRole("radio")).toBeDisabled();
    await expect(picker.getByRole("radio", { name: /13:00 às 18:00/ })).toBeEnabled();

    // Hoje, a faixa da madrugada já passou (a menos que o relógio esteja dentro dela — 1 minuto por dia).
    await picker.getByLabel("Dia", { exact: true }).selectOption(today);
    const past = picker.getByTestId("delivery-schedule-slot").filter({ hasText: "00:00 às 00:01" });
    await expect(past).toContainText(/já passou|já começou/);
    await expect(past.getByRole("radio")).toBeDisabled();
    await visual(page, info, "checkout-faixas-bloqueadas");
    await noSideScroll(page);

    // Adultera: escolhe uma faixa livre e troca o valor enviado pela faixa lotada. O servidor recusa.
    await picker.getByLabel("Dia", { exact: true }).selectOption(tomorrow);
    await picker.getByRole("radio", { name: /13:00 às 18:00/ }).check();
    await page.locator('input[name="scheduledSlot"]').evaluate((el) => ((el as HTMLInputElement).value = "manha"));
    await submit(page);
    await expect(page.getByRole("main").getByRole("alert").filter({ hasText: /lotou/i })).toBeVisible();
    expect((await query("select count(*)::int as n from public.orders where tenant_id = $1", [store.tenant])).rows[0].n).toBe(1);
  });

  test("loja que não agenda: o checkout segue sem pedir dia e horário", async ({ page }) => {
    const store = await createStore({ schedule: false });
    await openCheckoutWithMotoboy(page, store);
    await expect(page.getByRole("main").getByTestId("delivery-schedule")).toHaveCount(0);
    await submit(page);
    await expect(page.getByRole("main").getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
    expect((await query("select delivery_date from public.orders where tenant_id = $1", [store.tenant])).rows[0].delivery_date).toBeNull();
    await expect(page.getByRole("main").getByTestId("order-delivery-schedule")).toHaveCount(0);
  });

  test("lojista edita no painel: auditoria 'user', faixas sobrepostas recusadas e o teto da plataforma vale", async ({ page }, info) => {
    const store = await createStore();
    await login(page, store.owner.email);
    await page.goto("/painel/configuracoes/entrega");
    const editor = page.getByRole("main").getByTestId("own-delivery-schedule");
    await hydrated(editor.getByLabel("Antecedência mínima", { exact: false }));
    await visual(page, info, "painel-agendamento");
    await noSideScroll(page);
    const axe = await new AxeBuilder({ page }).include("[data-testid=own-delivery-schedule]").withTags(TAGS).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);

    // Faixa sobreposta: recusada com a explicação, nada gravado.
    await editor.getByTestId("own-delivery-schedule-add-slot").click();
    await editor.getByLabel("Início").nth(2).fill("10:00");
    await editor.getByLabel("Fim").nth(2).fill("11:00");
    await editor.getByRole("button", { name: "Salvar agendamento" }).click();
    await expect(editor.getByRole("alert").first()).toContainText(/sobrep/i);
    expect((await query("select jsonb_array_length(slots)::int as n from public.own_delivery_schedule where tenant_id = $1", [store.tenant])).rows[0].n).toBe(2);

    // Teto da plataforma (30 dias por padrão): 31 é recusado.
    await editor.getByRole("button", { name: "Remover faixa" }).nth(2).click();
    await editor.getByLabel(/Até quantos dias à frente/).fill("31");
    await editor.getByRole("button", { name: "Salvar agendamento" }).click();
    await expect(editor.getByRole("alert").first()).toContainText(/dias/i);
    expect((await query("select max_days_ahead from public.own_delivery_schedule where tenant_id = $1", [store.tenant])).rows[0].max_days_ahead).toBe(7);

    // Salva de verdade: vale na vitrine e fica auditado com ator 'user', sem dado de cliente.
    await editor.getByLabel(/Até quantos dias à frente/).fill("10");
    await editor.getByLabel("Pedidos por faixa (vazio = sem limite)").first().fill("3");
    await editor.getByRole("button", { name: "Salvar agendamento" }).click();
    await expect(editor.getByTestId("own-delivery-schedule-saved")).toContainText("Agendamento salvo");
    const row = (await query("select max_days_ahead, slots from public.own_delivery_schedule where tenant_id = $1", [store.tenant])).rows[0];
    expect(row.max_days_ahead).toBe(10);
    expect(row.slots[0].capacity).toBe(3);
    const audit = (await query("select actor_type, reason, before, after from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_SCHEDULE_UPDATED' order by created_at desc limit 1", [store.tenant])).rows[0];
    expect(audit.actor_type).toBe("user");
    expect(JSON.stringify(audit)).not.toContain("example.test");
  });

  test("MASTER edita pela ficha (motivo obrigatório, auditoria 'master', lojista vê «ajustado pela plataforma»); suporte só lê; tetos da plataforma só o MASTER grava", async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    const store = await createStore();
    const roles = JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>;
    const masterEmail = roles.MANAGER!;
    const supportEmail = roles.SUPPORT!;
    const masterId = (await query("select id from auth.users where email = $1", [masterEmail])).rows[0].id as string;
    const supportId = (await query("select id from auth.users where email = $1", [supportEmail])).rows[0].id as string;
    const masterContext = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const supportContext = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const masterPage = await masterContext.newPage();
    const supportPage = await supportContext.newPage();
    const limitsBefore = (await query("select max_days_ahead, default_lead_hours from public.own_delivery_platform_limits")).rows[0];
    try {
      await login(masterPage, masterEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [masterId]);
      await masterPage.goto(`/master/lojas/${store.tenant}`);
      const editor = masterPage.getByRole("main").getByTestId("store-own-delivery").getByTestId("master-own-delivery-schedule");
      await hydrated(editor.getByLabel(/Antecedência mínima/));
      await visual(masterPage, info, "master-ficha-agendamento");
      await noSideScroll(masterPage);

      // Sem motivo o navegador barra (e o servidor também): nada muda.
      await editor.getByLabel(/Até quantos dias à frente/).fill("5");
      await editor.getByRole("button", { name: "Salvar agendamento" }).click();
      expect((await query("select max_days_ahead from public.own_delivery_schedule where tenant_id = $1", [store.tenant])).rows[0].max_days_ahead).toBe(7);

      await editor.getByLabel(/Motivo da alteração/).fill("Ajuste a pedido do lojista");
      await editor.getByRole("button", { name: "Salvar agendamento" }).click();
      await expect(editor.getByTestId("master-own-delivery-schedule-saved")).toContainText("Agendamento salvo");
      expect((await query("select max_days_ahead from public.own_delivery_schedule where tenant_id = $1", [store.tenant])).rows[0].max_days_ahead).toBe(5);
      const audit = (await query("select actor_type, actor_user_id, reason from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_SCHEDULE_UPDATED' order by created_at desc limit 1", [store.tenant])).rows[0];
      expect(audit.actor_type).toBe("master");
      expect(audit.actor_user_id).toBe(masterId);
      expect(audit.reason).toBe("Ajuste a pedido do lojista");

      // O lojista vê que foi a plataforma.
      await login(page, store.owner.email);
      await page.goto("/painel/configuracoes/entrega");
      await expect(page.getByRole("main").getByTestId("own-delivery-schedule-platform-note")).toContainText("Ajustado pela plataforma em");

      // Suporte: vê, mas sem salvar.
      await login(supportPage, supportEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT') on conflict (user_id) do update set role = 'SUPPORT_AGENT'", [supportId]);
      await supportPage.goto(`/master/lojas/${store.tenant}`);
      const supportEditor = supportPage.getByRole("main").getByTestId("master-own-delivery-schedule");
      await expect(supportEditor.getByLabel(/Antecedência mínima/)).toBeDisabled();
      await expect(supportEditor.getByRole("button", { name: "Salvar agendamento" })).toHaveCount(0);
      await supportPage.goto("/master/configuracoes");
      const supportLimits = supportPage.getByRole("main").getByTestId("platform-delivery-limits");
      await expect(supportLimits.getByLabel(/Teto: dias à frente/)).toBeDisabled();
      await expect(supportLimits.getByRole("button", { name: "Salvar limites e padrões" })).toHaveCount(0);

      // Tetos e padrões da plataforma: o MASTER grava com motivo; a auditoria não tem loja e o valor vale na próxima gravação.
      await masterPage.goto("/master/configuracoes");
      const limits = masterPage.getByRole("main").getByTestId("platform-delivery-limits");
      await hydrated(limits.getByLabel(/Teto: dias à frente/));
      await visual(masterPage, info, "master-limites-agendamento");
      await noSideScroll(masterPage);
      await limits.getByLabel(/Teto: dias à frente/).fill("12");
      await limits.getByLabel(/Padrão loja nova: dias à frente/).fill("5");
      await limits.getByLabel(/Motivo da alteração/).fill("Janela menor no piloto");
      await limits.getByRole("button", { name: "Salvar limites e padrões" }).click();
      await expect(limits.getByTestId("platform-delivery-limits-saved")).toContainText("Limites e padrões salvos");
      expect((await query("select max_days_ahead from public.own_delivery_platform_limits")).rows[0].max_days_ahead).toBe(12);
      const limitsAudit = (await query("select actor_type, tenant_id from public.audit_logs where action = 'OWN_DELIVERY_PLATFORM_LIMITS_UPDATED' order by created_at desc limit 1")).rows[0];
      expect(limitsAudit.actor_type).toBe("master");
      expect(limitsAudit.tenant_id).toBeNull();

      // Valor fora do permitido (padrão acima do teto) é recusado.
      await limits.getByLabel(/Padrão loja nova: dias à frente/).fill("40");
      await limits.getByLabel(/Motivo da alteração/).fill("Tentativa inválida");
      await limits.getByRole("button", { name: "Salvar limites e padrões" }).click();
      await expect(limits.getByRole("alert")).toContainText(/fora do permitido/i);
      expect((await query("select default_max_days_ahead from public.own_delivery_platform_limits")).rows[0].default_max_days_ahead).toBe(5);
    } finally {
      await query("update public.own_delivery_platform_limits set max_days_ahead = $1, default_lead_hours = $2, default_max_days_ahead = 7", [limitsBefore.max_days_ahead, limitsBefore.default_lead_hours]);
      await query("delete from public.platform_admins where user_id = any($1::uuid[])", [[masterId, supportId]]);
      await masterContext.close();
      await supportContext.close();
    }
  });

  test("master desliga → some (checkout sem dia e horário, editor some, ficha fora do plano); liga de novo → volta", async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    const store = await createStore();
    const planId = (await query("select plan_id from public.subscriptions where tenant_id = $1", [store.tenant])).rows[0].plan_id as string;
    const masterEmail = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const masterId = (await query("select id from auth.users where email = $1", [masterEmail])).rows[0].id as string;
    const context = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const masterPage = await context.newPage();
    try {
      await login(masterPage, masterEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [masterId]);
      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, false);

      await openCheckoutWithMotoboy(page, store);
      await expect(page.getByRole("main").getByTestId("delivery-schedule")).toHaveCount(0);

      await login(page, store.owner.email);
      await page.goto("/painel/configuracoes/entrega");
      await expect(page.getByRole("main").getByTestId("own-delivery-schedule")).toHaveCount(0);
      await masterPage.goto(`/master/lojas/${store.tenant}`);
      await expect(masterPage.getByRole("main").getByTestId("master-own-delivery-schedule-off")).toContainText("Agendamento fora do plano");
      await visual(masterPage, info, "master-agendamento-fora-do-plano");

      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, true);
      await page.goto("/painel/configuracoes/entrega");
      await expect(page.getByRole("main").getByTestId("own-delivery-schedule")).toBeVisible();
      await openCheckoutWithMotoboy(page, store);
      await expect(page.getByRole("main").getByTestId("delivery-schedule")).toBeVisible();
    } finally {
      await query("delete from public.platform_admins where user_id = $1", [masterId]);
      await context.close();
    }
  });
});
