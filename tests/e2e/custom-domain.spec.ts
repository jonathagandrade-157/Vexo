import AxeBuilder from "@axe-core/playwright";
import { chromium, expect, test, type Page } from "@playwright/test";

import { addBuyerProduct, fillCheckout, hydrated, login, query, resetCheckoutRateLimit, seedBuyerProduct, slug, tenantId, unique, visual } from "./local-commerce";

/**
 * Parte H — domínio próprio em linguagem de lojista. Supabase local descartável; o DNS do lojista e a API de domínios da
 * Vercel são trocados por um servidor em loopback (tests/e2e/domain-stub.mjs), então nenhum DNS real nem credencial existe.
 * Prova: passos numerados, todos os registros de uma vez com "Copiar", valores de apontamento vindos da API (nunca fixos),
 * guias por provedor, conferência automática sem clique, cada estado (aguardando DNS, valor diferente, verificando, emitindo
 * o certificado, no ar, sem credencial, plano sem o recurso, desafio expirado), www/raiz com redirecionamento, o endereço da
 * Only Seller levando ao domínio próprio sem quebrar carrinho e checkout, e axe AA claro/escuro.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1" || !process.env.E2E_DOMAIN_STUB_URL, "Only disposable loopback services.");

const STUB = process.env.E2E_DOMAIN_STUB_URL!;
const PAGE = "/painel/configuracoes/dominio";
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function stub(path: string, body?: unknown) {
  const response = await fetch(`${STUB}${path}`, { method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" } });
  return response.json();
}
const setDns = (name: string, type: "TXT" | "A" | "CNAME", values: string[]) => stub("/__dns", { name, type, values });

async function resetAll() {
  await stub("/__reset", {});
  await query("delete from public.tenant_domains where tenant_id = $1", [await tenantId()]);
}

async function addDomain(page: Page, domain: string) {
  await page.goto(PAGE);
  const main = page.getByRole("main");
  const field = main.getByLabel("Seu domínio", { exact: true });
  await hydrated(field);
  await field.fill(domain);
  await main.getByRole("button", { name: "Cadastrar domínio", exact: true }).click();
  const card = main.getByTestId("domain-card");
  await expect(card).toBeVisible();
  return card;
}

const SCHEMES = ["light", "dark"] as const;
async function inScheme(page: Page, scheme: (typeof SCHEMES)[number]) {
  await page.emulateMedia({ colorScheme: scheme });
  await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
  await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation instanceof CSSTransition).map((animation) => animation.finished.catch(() => undefined))));
}

test.describe("domínio próprio", () => {
  test.beforeEach(async () => {
    await resetAll();
  });
  test.afterEach(async () => {
    await resetAll();
  });

  test("passos, todos os registros, copiar, guias, conferência automática e cada estado até ficar no ar", async ({ page }, info) => {
    const domain = `loja-${unique()}.com.br`;
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await login(page);
    const card = await addDomain(page, domain);

    // Etapas numeradas, na 2: copiar os registros.
    await expect(card.getByTestId("domain-steps").locator("li[data-step]")).toHaveCount(3);
    await expect(card.getByTestId("domain-steps").locator('li[data-state="current"]')).toHaveAttribute("data-step", "2");

    // Todos os registros de uma vez: TXT de posse + A da raiz + CNAME do www (opcional). Valores do apontamento vêm da API (menor rank).
    const txt = card.getByTestId("domain-record-txt");
    const main = card.getByTestId("domain-record-main");
    const alt = card.getByTestId("domain-record-alt");
    await expect(main).toBeVisible();
    await expect(main.getByTestId("domain-record-main-host")).toHaveText("@");
    await expect(main.getByTestId("domain-record-main-value")).toHaveText("203.0.113.10");
    await expect(alt.getByTestId("domain-record-alt-host")).toHaveText("www");
    await expect(alt.getByTestId("domain-record-alt-value")).toHaveText("cname.stub-vercel-dns.test.");
    await expect(alt).toHaveAttribute("data-required", "false");
    await expect(txt.getByTestId("domain-record-txt-host")).toHaveText("_vexo-challenge");
    await expect(card).toHaveAttribute("data-phase", "awaiting_dns");
    for (const record of [txt, main, alt]) await expect(record).toHaveAttribute("data-check", "waiting");
    await expect(card.getByTestId("domain-polling-note")).toContainText("a cada 30 segundos");
    await visual(page, info, "dominio-aguardando");

    // Copiar: cada campo copia o que está na tela.
    const token = (await txt.getByTestId("domain-record-txt-value").innerText()).trim();
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    for (const [key, expected] of [["txt", token], ["main", "203.0.113.10"]] as const) {
      const copy = card.getByTestId(`domain-copy-${key}-value`);
      await copy.click();
      await expect(copy).toHaveAttribute("data-state", "ok");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
    }

    // Guias por provedor: 6 abas, 3 a 5 passos só de texto; o da Cloudflare avisa da nuvem cinza.
    const panel = card.getByTestId("domain-provider-panel");
    for (const id of ["registro-br", "hostinger", "godaddy", "locaweb", "cloudflare", "outro"]) {
      await card.getByTestId(`domain-provider-tab-${id}`).click();
      await expect(card.getByTestId(`domain-provider-tab-${id}`)).toHaveAttribute("aria-selected", "true");
      expect(await panel.locator("ol > li").count()).toBeGreaterThanOrEqual(3);
      expect(await panel.locator("ol > li").count()).toBeLessThanOrEqual(5);
      await expect(panel.locator("img")).toHaveCount(0);
    }
    await card.getByTestId("domain-provider-tab-cloudflare").click();
    await expect(card.getByTestId("domain-provider-note")).toContainText("nuvem cinza (somente DNS)");
    await card.getByTestId("domain-provider-tab-cloudflare").press("ArrowRight");
    await expect(card.getByTestId("domain-provider-tab-outro")).toHaveAttribute("aria-selected", "true");

    // Conferência automática, sem clique: TXT com valor errado → "Valor diferente" mostrando o que o DNS devolveu.
    await setDns(`_vexo-challenge.${domain}`, "TXT", ["valor-errado"]);
    await expect(txt).toHaveAttribute("data-check", "different", { timeout: 15_000 });
    await expect(txt.getByTestId("domain-record-txt-found")).toContainText("valor-errado");
    await expect(card.getByTestId("domain-phase-detail")).toContainText("valor diferente");

    // TXT certo → posse confirmada, domínio ligado à Vercel (stub), verificando o apontamento (ainda não aponta).
    await setDns(`_vexo-challenge.${domain}`, "TXT", [token]);
    await card.getByTestId("domain-check-now").click();
    await expect(card).toHaveAttribute("data-phase", "verifying", { timeout: 15_000 });
    expect((await stub("/__domains")) as Record<string, unknown>).toHaveProperty([domain]);
    expect((await query("select status from public.tenant_domains where domain = $1", [domain])).rows[0].status).toBe("active");
    await expect(card.getByTestId("domain-steps").locator('li[data-state="current"]')).toHaveAttribute("data-step", "3");

    // Apontamento com valor diferente → erro com a ação; mostra o valor encontrado.
    await setDns(domain, "A", ["192.0.2.55"]);
    await card.getByTestId("domain-check-now").click();
    await expect(main).toHaveAttribute("data-check", "different", { timeout: 15_000 });
    await expect(main.getByTestId("domain-record-main-found")).toContainText("192.0.2.55");
    await expect(card).toHaveAttribute("data-phase", "error");
    await expect(card.getByTestId("domain-phase-title")).toHaveText("O apontamento está com valor diferente");
    await visual(page, info, "dominio-valor-diferente");

    // Apontamento certo (A e CNAME do www) e a Vercel confere → emitindo o certificado.
    await setDns(domain, "A", ["203.0.113.10"]);
    await setDns(`www.${domain}`, "CNAME", ["cname.stub-vercel-dns.test"]);
    await stub("/__vercel", { misconfigured: false });
    await card.getByTestId("domain-check-now").click();
    await expect(card).toHaveAttribute("data-phase", "issuing_certificate", { timeout: 15_000 });
    await expect(main).toHaveAttribute("data-check", "found");
    await expect(alt).toHaveAttribute("data-check", "found");
    await expect(card.getByTestId("domain-phase-title")).toHaveText("Emitindo o certificado de segurança");

    // Passada a janela do certificado → no ar, com o link.
    await query("update public.tenant_domains set vercel_registered_at = now() - interval '20 minutes' where domain = $1", [domain]);
    await card.getByTestId("domain-check-now").click();
    await expect(card).toHaveAttribute("data-phase", "live", { timeout: 15_000 });
    await expect(card.getByTestId("domain-live-link")).toHaveAttribute("href", `https://${domain}`);
    await expect(card.getByTestId("domain-steps").locator('li[data-state="done"]')).toHaveCount(3);
    await visual(page, info, "dominio-no-ar");

    // www e raiz: o lojista escolhe incluir o outro endereço; ele redireciona para o principal (308) na Vercel.
    await expect(card.getByTestId("domain-alternate")).toHaveAttribute("data-state", "not_added");
    await card.getByTestId("domain-alt-enable").click();
    await expect(card.getByTestId("domain-alternate")).toHaveAttribute("data-state", "redirecting", { timeout: 15_000 });
    const registered = (await stub("/__domains")) as Record<string, { redirect?: string }>;
    expect(registered[`www.${domain}`]?.redirect).toBe(domain);
    expect(registered[domain]?.redirect).toBeUndefined();
  });

  test("www como principal: a raiz é o endereço alternativo e redireciona para o www", async ({ page }) => {
    const zone = `loja-${unique()}.com.br`;
    const domain = `www.${zone}`;
    await login(page);
    const card = await addDomain(page, domain);
    await expect(card.getByTestId("domain-record-txt-host")).toHaveText("_vexo-challenge.www");
    await expect(card.getByTestId("domain-record-main-host")).toHaveText("www");
    await expect(card.getByTestId("domain-record-main")).toContainText("CNAME");
    await expect(card.getByTestId("domain-record-alt-host")).toHaveText("@");
    const token = (await card.getByTestId("domain-record-txt-value").innerText()).trim();
    await setDns(`_vexo-challenge.${domain}`, "TXT", [token]);
    await setDns(domain, "CNAME", ["cname.stub-vercel-dns.test."]);
    await stub("/__vercel", { misconfigured: false });
    await card.getByTestId("domain-check-now").click();
    await expect(card).toHaveAttribute("data-phase", "issuing_certificate", { timeout: 15_000 });
    await card.getByTestId("domain-alt-enable").click();
    await expect(card.getByTestId("domain-alternate")).toHaveAttribute("data-state", "redirecting", { timeout: 15_000 });
    expect(((await stub("/__domains")) as Record<string, { redirect?: string }>)[zone]?.redirect).toBe(domain);
  });

  test("ambiente sem credencial da Vercel: só o TXT, mensagem honesta, domínio salvo, sem erro técnico", async ({ page }) => {
    await stub("/__vercel", { mode: "noauth" });
    const domain = `loja-${unique()}.com.br`;
    await login(page);
    const card = await addDomain(page, domain);
    await expect(card.getByTestId("domain-manual-note")).toBeVisible();
    await expect(card.getByTestId("domain-record-main")).toHaveCount(0);
    const token = (await card.getByTestId("domain-record-txt-value").innerText()).trim();
    await setDns(`_vexo-challenge.${domain}`, "TXT", [token]);
    await card.getByTestId("domain-check-now").click();
    await expect(card).toHaveAttribute("data-phase", "manual", { timeout: 15_000 });
    await expect(card.getByTestId("domain-phase-detail")).toHaveText("A conexão automática está sendo configurada pela equipe; seu domínio fica salvo.");
    await expect(card.getByTestId("domain-error")).toHaveCount(0);
    expect(await card.innerText()).not.toMatch(/vercel|token|api\b/i);
    expect((await query("select status from public.tenant_domains where domain = $1", [domain])).rows[0].status).toBe("active");
  });

  test("desafio expirado: erro com a ação de gerar registros novos, e o valor novo aparece", async ({ page }) => {
    const domain = `loja-${unique()}.com.br`;
    await login(page);
    const card = await addDomain(page, domain);
    const first = (await card.getByTestId("domain-record-txt-value").innerText()).trim();
    await query("update public.tenant_domains set verification_expires_at = now() - interval '1 hour' where domain = $1", [domain]);
    await card.getByTestId("domain-check-now").click();
    await expect(card).toHaveAttribute("data-phase", "error", { timeout: 15_000 });
    await expect(card.getByTestId("domain-phase-title")).toHaveText("Os registros expiraram");
    await card.getByTestId("domain-regenerate").click();
    await expect(card).toHaveAttribute("data-phase", "awaiting_dns", { timeout: 15_000 });
    const second = (await card.getByTestId("domain-record-txt-value").innerText()).trim();
    expect(second).toMatch(/^[0-9a-f]{32}$/);
    expect(second).not.toBe(first);
  });

  test("plano sem domínio próprio: a tela explica e leva aos planos, sem formulário", async ({ page }) => {
    const tid = await tenantId();
    const original = (await query("select plan_id from public.subscriptions where tenant_id = $1", [tid])).rows[0].plan_id as string;
    await query("update public.subscriptions set plan_id = (select id from public.plans where slug = 'basic') where tenant_id = $1", [tid]);
    try {
      await login(page);
      await page.goto(PAGE);
      const main = page.getByRole("main");
      await expect(main.getByTestId("domain-not-in-plan")).toBeVisible();
      await expect(main.getByTestId("domain-add-form")).toHaveCount(0);
      await expect(main.getByTestId("domain-see-plans")).toHaveAttribute("href", "/painel/assinatura");
    } finally {
      await query("update public.subscriptions set plan_id = $2 where tenant_id = $1", [tid, original]);
    }
  });

  test("axe AA, claro e escuro, no estado com registros", async ({ page }, info) => {
    const domain = `loja-${unique()}.com.br`;
    await login(page);
    const card = await addDomain(page, domain);
    await expect(card.getByTestId("domain-record-main")).toBeVisible();
    await setDns(`_vexo-challenge.${domain}`, "TXT", ["valor-errado"]);
    await expect(card.getByTestId("domain-record-txt")).toHaveAttribute("data-check", "different", { timeout: 15_000 });
    for (const scheme of SCHEMES) {
      await inScheme(page, scheme);
      await visual(page, info, `dominio-${scheme}`);
      const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
      expect(results.violations.map((violation) => `${scheme} ${violation.id}: ${violation.nodes[0]?.target.join(" ")}`)).toEqual([]);
    }
    await inScheme(page, "light");
  });
});

test.describe("endereço da Only Seller com o domínio próprio no ar", () => {
  test.beforeEach(async () => {
    await resetAll();
  });
  test.afterEach(async () => {
    await resetAll();
  });

  async function seedLiveDomain(domain: string, checkedAgo = "1 minute") {
    await query(
      `insert into public.tenant_domains (tenant_id, domain, domain_type, is_primary, status, verified_at, vercel_domain_status, vercel_registered_at, vercel_last_checked_at)
       values ($1, $2, 'custom', true, 'active', now(), 'registered', now() - interval '1 hour', now() - $3::interval)`,
      [await tenantId(), domain, checkedAgo],
    );
  }

  test("início e produto levam ao domínio próprio; carrinho e checkout seguem funcionando e o pedido é criado", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "comportamento do servidor: um perfil basta");
    await resetCheckoutRateLimit();
    const domain = `loja-${unique()}.com.br`;
    const item = await seedBuyerProduct(5);
    await addBuyerProduct(page, item.productSlug);

    await seedLiveDomain(domain);

    const home = await page.request.get(`/loja/${slug}?q=camisa`, { maxRedirects: 0 });
    expect(home.status()).toBe(307);
    expect(home.headers().location).toBe(`https://${domain}/?q=camisa`);
    const product = await page.request.get(`/loja/${slug}/produto/${item.productSlug}`, { maxRedirects: 0 });
    expect(product.status()).toBe(307);
    expect(product.headers().location).toBe(`https://${domain}/produto/${item.productSlug}`);

    // O carrinho e o checkout no endereço da Only Seller nunca redirecionam: o pedido é criado normalmente.
    expect((await page.request.get(`/loja/${slug}/carrinho`, { maxRedirects: 0 })).status()).toBe(200);
    await fillCheckout(page);
    await expect(page).toHaveURL(new RegExp(`/loja/${slug}/checkout$`));
    await page.getByRole("main").getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
    await expect(page.getByRole("main").getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/loja/${slug}/pedido/`));
    expect((await query("select count(*)::int as n from public.orders where tenant_id = $1 and created_at > now() - interval '2 minutes'", [await tenantId()])).rows[0].n).toBeGreaterThan(0);

    // No próprio domínio não há redirecionamento (nem laço): a vitrine abre com os caminhos limpos.
    await query("update public.tenant_domains set status = 'active' where domain = $1", [domain]);
    const port = new URL(String(info.project.use.baseURL)).port;
    const origin = `http://${domain}:${port}`;
    const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${domain} 127.0.0.1`, `--unsafely-treat-insecure-origin-as-secure=${origin}`] });
    try {
      const shop = await (await browser.newContext()).newPage();
      await shop.goto(`${origin}/produto/${item.productSlug}`);
      await expect(shop).toHaveURL(`${origin}/produto/${item.productSlug}`);
      await expect(shop.getByRole("main").getByRole("heading", { name: item.name })).toBeVisible();
      await shop.goto(`${origin}/`);
      await expect(shop).toHaveURL(`${origin}/`);
    } finally {
      await browser.close();
    }
  });

  test("na dúvida não redireciona: estado velho, ainda emitindo o certificado ou domínio não ligado", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "comportamento do servidor: um perfil basta");
    const domain = `loja-${unique()}.com.br`;
    await seedLiveDomain(domain, "8 days");
    expect((await page.request.get(`/loja/${slug}`, { maxRedirects: 0 })).status()).toBe(200);

    await query("update public.tenant_domains set vercel_last_checked_at = now(), vercel_registered_at = now() - interval '2 minutes' where domain = $1", [domain]);
    expect((await page.request.get(`/loja/${slug}`, { maxRedirects: 0 })).status()).toBe(200);

    await query("update public.tenant_domains set vercel_registered_at = now() - interval '1 hour', vercel_domain_status = 'configuration_error' where domain = $1", [domain]);
    expect((await page.request.get(`/loja/${slug}`, { maxRedirects: 0 })).status()).toBe(200);

    await query("update public.tenant_domains set vercel_domain_status = 'registered' where domain = $1", [domain]);
    expect((await page.request.get(`/loja/${slug}`, { maxRedirects: 0 })).status()).toBe(307);
  });
});
