import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { login, masterSetPlanFeature, query, unique, visual } from "./local-commerce";

/**
 * F-1c — entregas do dia da entrega própria. Supabase local descartável, dados sintéticos, uma loja nova por teste. Prova: a rota
 * do dia (atrasadas, hoje, entregues hoje, contagem de agendadas e de aguardando pagamento) com endereço, telefone, janela e o que
 * cobrar na porta; "Saiu para entrega" e "Entregue" andam o pedido pela máquina de estados e gravam os instantes; o aviso ao
 * cliente é só um link wa.me (nada é enviado); pagamento na entrega só entrega com o recebimento confirmado; pedido cancelado
 * depois de a tela abrir é recusado com a mensagem; quem não tem a permissão vê o motivo ou não vê o botão; outra loja nunca
 * aparece; "master desliga → some"; axe AA; 360 px sem rolagem lateral. Depende dos rascunhos own-delivery-zones/scheduling e
 * own-delivery-route.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const FEATURE_NAME = "Entregas do dia (entrega própria)";
const apiUrl = () => process.env.NEXT_PUBLIC_SUPABASE_URL!;
/** O número do pedido é único no banco inteiro: cada execução (e cada perfil) usa o seu sufixo. */
const RUN = unique().slice(0, 6);
const num = (label: string) => `${label}-${RUN}`;

test.beforeEach(async () => {
  const applied = (await query("select count(*)::int as n from public.features where key = 'own_delivery_route'")).rows[0].n as number;
  test.skip(applied === 0, "Rascunho docs/drafts/own-delivery-route.sql não aplicado.");
});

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

async function createStore(roleKey: "OWNER" | "OPERATOR" | "SUPPORT" = "OWNER") {
  const owner = await createAccount("f1c-dono");
  const tenant = (
    await query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
       values ('Loja Exemplo Sintética', $1, $2, 'active', now(), 'whatsapp', '11999999999') returning id`,
      [`f1c-${unique()}`, owner.userId],
    )
  ).rows[0].id as string;
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenant, owner.userId]);
  await query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenant]);
  let member = owner;
  if (roleKey !== "OWNER") {
    member = await createAccount(`f1c-${roleKey.toLowerCase()}`);
    await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = $3", [tenant, member.userId, roleKey]);
  }
  return { tenant, owner, member };
}

/** Dia em Brasília daqui a `n` dias, calculado no banco para não depender do relógio do runner. */
const dayExpr = (n: number) => `((now() at time zone 'America/Sao_Paulo')::date + ${n})`;

interface SeedOrder {
  number?: string;
  status?: string;
  provider?: string;
  channel?: "gateway" | "external";
  method?: "pix" | "cash" | "card";
  total?: number;
  changeFor?: number | null;
  day?: number | null;
  slot?: [string, string] | null;
  customer?: string;
  phone?: string;
  outAgo?: string | null;
  doneAgo?: string | null;
  street?: string;
}

async function seedOrder(tenant: string, o: SeedOrder = {}) {
  const channel = o.channel ?? "gateway";
  const status = o.status ?? "PAID";
  const payment = channel === "external" ? "EXTERNAL" : status === "PENDING" ? "PENDING" : "APPROVED";
  const number = num(o.number ?? `F1C-${unique().slice(0, 8)}`);
  const day = o.day === undefined || o.day === null ? "null" : dayExpr(o.day);
  const id = (
    await query(
      `insert into public.orders (tenant_id, order_number, status, payment_status, payment_channel, requested_payment_method, cash_change_for, customer_name, customer_email, customer_phone,
                                  shipping_address, shipping_method, shipping_provider, subtotal, total, delivery_date, delivery_slot_id, delivery_slot_start, delivery_slot_end,
                                  delivery_out_at, delivery_done_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'cliente@example.test', $9,
               jsonb_build_object('zip','13010000','street',$10::text,'number','10','complement','apto 2','neighborhood','Centro','city','Campinas','state','SP'),
               'Motoboy', $11, $12, $12, ${day}, $13, $14, $15,
               ${o.outAgo ? `now() - interval '${o.outAgo}'` : "null"}, ${o.doneAgo ? `now() - interval '${o.doneAgo}'` : "null"})
       returning id`,
      [
        tenant,
        number,
        status,
        payment,
        channel,
        channel === "external" ? (o.method ?? "cash") : null,
        o.changeFor ?? null,
        o.customer ?? "Maria da Silva",
        o.phone ?? "11987654321",
        o.street ?? "Rua das Flores",
        o.provider ?? "own_delivery",
        o.total ?? 80,
        o.slot ? "faixa" : null,
        o.slot?.[0] ?? null,
        o.slot?.[1] ?? null,
      ],
    )
  ).rows[0].id as string;
  return { id, number };
}

const main = (page: Page) => page.getByRole("main");
const card = (page: Page, number: string) => main(page).getByTestId(`route-order-${number}`);
const orderRow = async (id: string) => (await query("select status, payment_status, delivery_out_at, delivery_done_at from public.orders where id = $1", [id])).rows[0];

async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

test.describe("F-1c: entregas do dia (entrega própria)", () => {
  test("a rota do dia: atrasadas, hoje, entregues hoje, agendadas e aguardando pagamento; só da própria loja", async ({ page }, info) => {
    const store = await createStore();
    const other = await createStore();
    await seedOrder(store.tenant, { number: "F1C-ATRASADA", day: -1, customer: "Carla Atrasada" });
    await seedOrder(store.tenant, { number: "F1C-MANHA", day: 0, slot: ["09:00", "12:00"], customer: "Ana Manhã" });
    await seedOrder(store.tenant, { number: "F1C-SEMDIA", customer: "Bruno Sem Dia" });
    await seedOrder(store.tenant, { number: "F1C-COBRAR", status: "PENDING", channel: "external", method: "cash", total: 79.9, changeFor: 100, customer: "Dora Dinheiro" });
    await seedOrder(store.tenant, { number: "F1C-FEITA", status: "DELIVERED", outAgo: "2 hours", doneAgo: "1 hour", customer: "Eva Entregue" });
    await seedOrder(store.tenant, { number: "F1C-DEPOIS", day: 3 });
    await seedOrder(store.tenant, { number: "F1C-NAOPAGO", status: "PENDING", channel: "gateway" });
    await seedOrder(store.tenant, { number: "F1C-CANCELADO", status: "CANCELLED" });
    await seedOrder(store.tenant, { number: "F1C-RETIRADA", provider: "pickup" });
    await seedOrder(other.tenant, { number: "F1C-OUTRA-LOJA", customer: "Cliente da outra loja" });

    await login(page, store.owner.email);
    await page.goto("/painel/pedidos/entregas");
    await expect(main(page).getByRole("heading", { level: 1 })).toHaveText("Entrega própria de hoje");

    const summary = main(page).getByTestId("delivery-route-summary");
    await expect(summary).toHaveAttribute("data-late", "1");
    await expect(summary).toHaveAttribute("data-today", "3");
    await expect(summary).toHaveAttribute("data-done", "1");
    await expect(summary).toContainText("4 entregas na rota · 1 já entregue hoje");
    await expect(main(page).getByTestId("route-notes")).toContainText("1 entrega agendada para os próximos dias.");
    await expect(main(page).getByTestId("route-notes")).toContainText("1 pedido aguarda pagamento e não entra na rota.");

    // Seções e ordem: atrasadas primeiro; em "hoje" a faixa das 9h vem antes dos sem horário.
    await expect(main(page).getByTestId("route-late").getByTestId(`route-order-${num("F1C-ATRASADA")}`)).toBeVisible();
    const today = main(page).getByTestId("route-today");
    await expect(today.getByTestId(/^route-order-/)).toHaveCount(3);
    await expect(today.getByTestId(/^route-order-/).first()).toHaveAttribute("data-testid", `route-order-${num("F1C-MANHA")}`);
    await expect(main(page).getByTestId("route-done").getByTestId(`route-order-${num("F1C-FEITA")}`)).toHaveAttribute("data-stage", "delivered");

    // Quem não entra.
    for (const hidden of ["F1C-DEPOIS", "F1C-NAOPAGO", "F1C-CANCELADO", "F1C-RETIRADA", "F1C-OUTRA-LOJA"]) await expect(main(page).getByTestId(`route-order-${num(hidden)}`)).toHaveCount(0);
    await expect(main(page)).not.toContainText("Cliente da outra loja");

    // Conteúdo do cartão: endereço, telefone, janela; pagamento na entrega com troco.
    const morningCard = card(page, num("F1C-MANHA"));
    await expect(morningCard.getByTestId("route-address")).toContainText("Rua das Flores, 10 - apto 2");
    await expect(morningCard.getByTestId("route-address")).toContainText("Centro · Campinas/SP · 13010-000");
    await expect(morningCard.getByTestId("route-phone").getByRole("link")).toHaveAttribute("href", "tel:11987654321");
    await expect(morningCard.getByTestId("route-phone")).toContainText("(11) 98765-4321");
    await expect(morningCard).toContainText("09:00 às 12:00");
    await expect(morningCard.getByTestId("route-collect")).toHaveCount(0);
    const cashCard = card(page, num("F1C-COBRAR"));
    await expect(cashCard.getByTestId("route-collect")).toContainText("Cobrar na entrega: R$");
    await expect(cashCard.getByTestId("route-collect")).toContainText("79,90");
    await expect(cashCard.getByTestId("route-collect")).toContainText("dinheiro");
    await expect(cashCard.getByTestId("route-collect")).toContainText("troco para R$");
    await expect(cashCard.getByTestId("route-collect")).toContainText("levar R$");
    await expect(cashCard.getByTestId("route-collect")).toContainText("20,10");

    // Alvos de toque de 44 px nas ações do cartão (ligar, marcar, avisar, ver pedido).
    for (const target of [
      morningCard.getByTestId("route-phone").getByRole("link"),
      morningCard.getByRole("button", { name: "Saiu para entrega" }),
      morningCard.getByRole("link", { name: "Ver pedido" }),
    ]) {
      const box = await target.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);
    }

    expect((await axeViolations(page)).length).toBe(0);
    await noSideScroll(page);
    await visual(page, info, "entregas-do-dia");
    await cashCard.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await visual(page, info, "entregas-cobrar-na-porta");
  });

  test("saiu para entrega → entregue: o pedido anda pelos estados, grava os instantes e o aviso é só um link wa.me", async ({ page }) => {
    const store = await createStore();
    const order = await seedOrder(store.tenant, { number: "F1C-FLUXO", slot: null, day: 0, customer: "Fábio Fluxo" });
    await login(page, store.owner.email);
    await page.goto("/painel/pedidos/entregas");
    const c = card(page, num("F1C-FLUXO"));
    await expect(c).toHaveAttribute("data-stage", "waiting");
    await expect(c.getByRole("link", { name: /Avisar no WhatsApp/ })).toHaveCount(0);
    await expect(c.getByRole("button", { name: "Entregue", exact: true })).toHaveCount(0);

    // Nenhuma chamada ao wa.me sai do servidor ou do navegador da tela: é só um link.
    const outbound: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("wa.me")) outbound.push(request.url());
    });

    // Só pelo teclado: foco no botão e Enter.
    await c.getByRole("button", { name: "Saiu para entrega" }).focus();
    await page.keyboard.press("Enter");
    await expect(c).toHaveAttribute("data-stage", "out");
    await expect(c.getByRole("button", { name: "Saiu para entrega" })).toHaveCount(0);
    await expect.poll(async () => (await orderRow(order.id)).status).toBe("SHIPPED");
    let row = await orderRow(order.id);
    expect(row.delivery_out_at).not.toBeNull();
    expect(row.delivery_done_at).toBeNull();

    const outLink = c.getByRole("link", { name: "Avisar no WhatsApp que saiu" });
    const outHref = (await outLink.getAttribute("href"))!;
    expect(outHref.startsWith("https://wa.me/5511987654321?text=")).toBe(true);
    expect(decodeURIComponent(outHref.split("?text=")[1]!)).toBe(`Olá Fábio! Seu pedido ${num("F1C-FLUXO")} saiu para entrega.`);
    await expect(outLink).toHaveAttribute("target", "_blank");
    await expect(outLink).toHaveAttribute("rel", /noopener/);

    await c.getByRole("button", { name: "Entregue", exact: true }).click();
    await expect(main(page).getByTestId("route-done").getByTestId(`route-order-${num("F1C-FLUXO")}`)).toHaveAttribute("data-stage", "delivered");
    await expect.poll(async () => (await orderRow(order.id)).status).toBe("DELIVERED");
    row = await orderRow(order.id);
    expect(row.delivery_done_at).not.toBeNull();
    const done = card(page, num("F1C-FLUXO"));
    await expect(done.getByRole("button")).toHaveCount(0);
    const doneHref = (await done.getByRole("link", { name: "Avisar no WhatsApp que entregou" }).getAttribute("href"))!;
    expect(decodeURIComponent(doneHref.split("?text=")[1]!)).toBe(`Olá Fábio! Seu pedido ${num("F1C-FLUXO")} foi entregue. Obrigado pela compra!`);
    expect(outbound).toEqual([]);

    const audit = (await query("select action, actor_type from public.audit_logs where resource_type = 'order' and resource_id = $1 and action like 'OWN_DELIVERY_%' order by created_at", [order.id])).rows;
    expect(audit.map((a) => a.action)).toEqual(["OWN_DELIVERY_OUT", "OWN_DELIVERY_DELIVERED"]);

    // O pedido mostra o estado novo no detalhe de sempre.
    await done.getByRole("link", { name: "Ver pedido" }).click();
    await expect(page).toHaveURL(new RegExp(`/painel/pedidos/${order.id}$`));
    await expect(main(page)).toContainText("Entregue");
  });

  test("pagamento na entrega: sai sem estar pago, cobra o valor e só entrega confirmando o recebimento", async ({ page }) => {
    const store = await createStore();
    const order = await seedOrder(store.tenant, { number: "F1C-DINHEIRO", status: "PENDING", channel: "external", method: "cash", total: 79.9, changeFor: 100 });
    await login(page, store.owner.email);
    await page.goto("/painel/pedidos/entregas");
    const c = card(page, num("F1C-DINHEIRO"));
    await c.getByRole("button", { name: "Saiu para entrega" }).click();
    await expect(c).toHaveAttribute("data-stage", "out");
    let row = await orderRow(order.id);
    expect(row.status).toBe("PENDING");
    expect(row.delivery_out_at).not.toBeNull();

    const outHref = (await c.getByRole("link", { name: "Avisar no WhatsApp que saiu" }).getAttribute("href"))!;
    const text = decodeURIComponent(outHref.split("?text=")[1]!);
    expect(text).toMatch(/Valor a pagar na entrega: R\$\s79,90 \(dinheiro\)/);
    expect(text).toMatch(/Levaremos troco para R\$\s100,00/);

    await expect(c.getByRole("button", { name: "Entregue", exact: true })).toHaveCount(0);
    await c.getByRole("button", { name: /^Entregue e recebido R\$/ }).click();
    await expect(main(page).getByTestId("route-done").getByTestId(`route-order-${num("F1C-DINHEIRO")}`)).toHaveAttribute("data-stage", "delivered");
    row = await orderRow(order.id);
    expect(row.status).toBe("DELIVERED");
    expect(row.payment_status).toBe("APPROVED");
    expect(row.delivery_done_at).not.toBeNull();
    await expect(card(page, num("F1C-DINHEIRO")).getByTestId("route-collect")).toHaveCount(0);
    const confirmed = (await query("select reason from public.audit_logs where resource_type = 'order' and resource_id = $1 and action = 'ORDER_PAYMENT_CONFIRMED'", [order.id])).rows;
    expect(confirmed.length).toBe(1);
  });

  test("pedido cancelado depois de a tela abrir: a marcação é recusada com a mensagem e nada muda", async ({ page }) => {
    const store = await createStore();
    const order = await seedOrder(store.tenant, { number: "F1C-CANCELA" });
    await login(page, store.owner.email);
    await page.goto("/painel/pedidos/entregas");
    const c = card(page, num("F1C-CANCELA"));
    await expect(c).toBeVisible();
    await query("update public.orders set status = 'CANCELLED' where id = $1", [order.id]);
    await c.getByRole("button", { name: "Saiu para entrega" }).click();
    await expect(c.getByTestId("route-error")).toHaveText("Este pedido foi cancelado.");
    await expect(c).toHaveAttribute("data-stage", "waiting");
    const row = await orderRow(order.id);
    expect(row.status).toBe("CANCELLED");
    expect(row.delivery_out_at).toBeNull();
  });

  test("permissões: operador marca mas não confirma pagamento; suporte não vê os pedidos", async ({ page }) => {
    const operator = await createStore("OPERATOR");
    await seedOrder(operator.tenant, { number: "F1C-OPERADOR-PAGO" });
    const cashOrder = await seedOrder(operator.tenant, { number: "F1C-OPERADOR-COBRAR", status: "PENDING", channel: "external", method: "card", total: 55 });
    await login(page, operator.member.email);
    await page.goto("/painel/pedidos/entregas");
    await expect(card(page, num("F1C-OPERADOR-PAGO")).getByRole("button", { name: "Saiu para entrega" })).toBeVisible();
    await card(page, num("F1C-OPERADOR-COBRAR")).getByRole("button", { name: "Saiu para entrega" }).click();
    const cashCard = card(page, num("F1C-OPERADOR-COBRAR"));
    await expect(cashCard).toHaveAttribute("data-stage", "out");
    await expect(cashCard.getByTestId("route-collect")).toContainText("cartão na maquininha");
    await expect(cashCard.getByTestId("route-needs-payments")).toContainText("permissão de pagamentos");
    await expect(cashCard.getByRole("button", { name: /Entregue/ })).toHaveCount(0);
    expect((await orderRow(cashOrder.id)).status).toBe("PENDING");

    const support = await createStore("SUPPORT");
    await seedOrder(support.tenant, { number: "F1C-SUPORTE" });
    await page.context().clearCookies();
    await login(page, support.member.email);
    await page.goto("/painel/pedidos/entregas");
    await expect(main(page)).toContainText("Sem permissão");
    await expect(main(page).getByTestId(`route-order-${num("F1C-SUPORTE")}`)).toHaveCount(0);
  });

  test("a loja sem pedidos de entrega própria vê a rota vazia e explicada", async ({ page }, info) => {
    const store = await createStore();
    await login(page, store.owner.email);
    await page.goto("/painel/pedidos/entregas");
    await expect(main(page).getByTestId("delivery-route-summary")).toHaveText("Nenhuma entrega na rota agora.");
    await expect(main(page).getByTestId("route-empty")).toHaveText("Nenhum pedido de entrega própria para hoje.");
    expect((await axeViolations(page)).length).toBe(0);
    await noSideScroll(page);
    await visual(page, info, "entregas-vazia");
  });

  test("master desliga → some (link em Pedidos, tela e marcações); liga de novo → volta", async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    const store = await createStore();
    const order = await seedOrder(store.tenant, { number: "F1C-MASTER" });
    const planId = (await query("select plan_id from public.subscriptions where tenant_id = $1", [store.tenant])).rows[0].plan_id as string;
    const masterEmail = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const masterId = (await query("select id from auth.users where email = $1", [masterEmail])).rows[0].id as string;
    const context = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const masterPage = await context.newPage();
    try {
      await login(page, store.owner.email);
      await page.goto("/painel/pedidos");
      await expect(main(page).getByTestId("delivery-route-link")).toBeVisible();
      await main(page).getByTestId("delivery-route-link").click();
      await expect(card(page, num("F1C-MASTER"))).toBeVisible();

      await login(masterPage, masterEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [masterId]);
      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, false);

      await page.goto("/painel/pedidos");
      await expect(main(page).getByRole("heading", { level: 1, name: "Pedidos" })).toBeVisible();
      await expect(main(page).getByTestId("delivery-route-link")).toHaveCount(0);
      await page.goto("/painel/pedidos/entregas");
      await expect(main(page).getByTestId("delivery-route-not-in-plan")).toContainText("As entregas do dia não estão no seu plano");
      await expect(main(page).getByTestId(`route-order-${num("F1C-MASTER")}`)).toHaveCount(0);
      // O banco recusa a marcação mesmo com o plano sem a chave: o pedido fica como estava.
      const refused = await query("select public.own_delivery_route_enabled($1) as enabled", [store.tenant]);
      expect(refused.rows[0].enabled).toBe(false);
      const markError = await query("select public.own_delivery_route_mark($1, $2, 'out')", [store.tenant, order.id], store.owner.userId).then(
        () => null,
        (error: Error) => error,
      );
      expect(markError?.message).toMatch(/feature disabled/);
      expect((await orderRow(order.id)).delivery_out_at).toBeNull();
      await visual(page, info, "entregas-fora-do-plano");

      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, true);
      await page.goto("/painel/pedidos");
      await expect(main(page).getByTestId("delivery-route-link")).toBeVisible();
      await page.goto("/painel/pedidos/entregas");
      await expect(card(page, num("F1C-MASTER"))).toBeVisible();
    } finally {
      await query("delete from public.platform_admins where user_id = $1", [masterId]);
      await context.close();
    }
  });
});

async function axeViolations(page: Page) {
  const result = await new AxeBuilder({ page }).include("main").withTags(TAGS).analyze();
  return result.violations;
}
