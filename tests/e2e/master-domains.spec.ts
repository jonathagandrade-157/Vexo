import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { hashDomainChallenge } from "../../lib/security/domain-challenge";
import { login, otherSlug, query, slug, unique, visual, watchErrors } from "./local-commerce";

/**
 * Parte H — domínios de todas as lojas no MASTER. Supabase local descartável; DNS e Vercel trocados pelo servidor em loopback
 * (tests/e2e/domain-stub.mjs). Prova: lista com o estado de cada domínio e a loja, filtro por estado e busca, credencial da
 * Vercel só como "Configurada / Não configurada" (valor nunca na página), "Verificar de novo" (posse por TXT e estado na
 * Vercel) só para MASTER, suporte lê sem o botão, lojista e visitante ficam fora, e axe AA claro e escuro.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1" || !process.env.E2E_DOMAIN_STUB_URL, "Only disposable loopback services.");

const STUB = process.env.E2E_DOMAIN_STUB_URL!;
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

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

async function addDomain(tenantId: string, domain: string, columns: Record<string, string | null>) {
  const names = ["tenant_id", "domain", "domain_type", "is_primary", ...Object.keys(columns)];
  const values = [tenantId, domain, "custom", false, ...Object.values(columns)];
  const placeholders = names.map((_, index) => (names[index]!.endsWith("_at") ? `$${index + 1}::timestamptz` : `$${index + 1}`));
  await query(`insert into public.tenant_domains (${names.join(", ")}) values (${placeholders.join(", ")})`, values);
}

const ago = (interval: string) => `(now() - interval '${interval}')`;
async function seedDomains(tid: string, otherTid: string) {
  const tag = unique();
  const d = {
    pending: `pendente-${tag}.com.br`,
    verifying: `verificando-${tag}.com.br`,
    live: `no-ar-${tag}.com.br`,
    error: `erro-${tag}.com.br`,
    other: `outra-${tag}.com.br`,
  };
  const hour = "1 hour";
  await addDomain(tid, d.pending, { status: "pending" });
  await addDomain(tid, d.verifying, {
    status: "verifying",
    verification_token_hash: hashDomainChallenge(`token-${tag}`),
    verification_expires_at: null,
  });
  await query("update public.tenant_domains set verification_expires_at = now() + interval '2 days' where domain = $1", [d.verifying]);
  await addDomain(tid, d.live, { status: "active", vercel_domain_status: "registered" });
  await query(`update public.tenant_domains set verified_at = now(), vercel_registered_at = ${ago(hour)}, vercel_last_checked_at = now() where domain = $1`, [d.live]);
  await addDomain(tid, d.error, { status: "active", vercel_domain_status: "configuration_error" });
  await query(`update public.tenant_domains set verified_at = now(), vercel_registered_at = ${ago(hour)}, vercel_last_checked_at = now() where domain = $1`, [d.error]);
  await addDomain(otherTid, d.other, { status: "active", vercel_domain_status: "registering" });
  return { tag, d };
}

async function cleanDomains(tid: string, otherTid: string, tag: string) {
  await query("delete from public.tenant_domains where tenant_id = any($1::uuid[]) and domain like any($2::text[])", [[tid, otherTid], [`%-${tag}.com.br`]]);
}

async function asRole(page: Page, role: "MASTER" | "SUPPORT_AGENT") {
  const { manager, managerId } = await ids();
  await login(page, manager);
  await query("insert into public.platform_admins (user_id, role) values ($1, $2) on conflict (user_id) do update set role = $2", [managerId, role]);
  return managerId;
}

test.describe("MASTER: domínios de todas as lojas", () => {
  test.afterEach(async () => {
    await stub("/__reset", {});
  });

  test("lista com loja e estado, filtro, busca, credencial só configurada/não e verificar de novo", async ({ page }, info) => {
    test.setTimeout(180_000);
    await stub("/__reset", {});
    const errors = watchErrors(page);
    const { tid, otherTid } = await ids();
    const { tag, d } = await seedDomains(tid, otherTid);
    const managerId = await asRole(page, "MASTER");
    try {
      await page.goto("/master/dominios");
      const main = page.getByRole("main");
      const row = (domain: string) => main.getByTestId("master-domain-row").filter({ hasText: domain });

      // A credencial da Vercel: só o estado. Nenhum valor (nem as variáveis sintéticas do teste) aparece na página.
      await expect(main.getByTestId("vercel-credential")).toContainText("Configurada");
      const html = await page.content();
      for (const secret of [process.env.VERCEL_API_TOKEN, process.env.VERCEL_PROJECT_ID, process.env.VERCEL_TEAM_ID]) if (secret) expect(html).not.toContain(secret);

      // Cada domínio com a loja e o estado certo.
      await expect(row(d.pending)).toHaveAttribute("data-state", "awaiting_dns");
      await expect(row(d.verifying)).toHaveAttribute("data-state", "verifying_ownership");
      await expect(row(d.live)).toHaveAttribute("data-state", "live");
      await expect(row(d.error)).toHaveAttribute("data-state", "error");
      await expect(row(d.other)).toHaveAttribute("data-state", "awaiting_pointing");
      await expect(row(d.live).locator(`a[href="/master/lojas/${tid}"]`)).toBeVisible();
      await expect(row(d.other).locator(`a[href="/master/lojas/${otherTid}"]`)).toBeVisible();
      await visual(page, info, "master-dominios");

      // Filtro por estado e busca por domínio.
      await main.getByTestId("domain-filter-error").click();
      await expect(page).toHaveURL(/estado=error/);
      await expect(row(d.error)).toBeVisible();
      await expect(row(d.live)).toHaveCount(0);
      await page.goto(`/master/dominios?q=${encodeURIComponent(d.other)}`);
      await expect(main.getByTestId("master-domain-row")).toHaveCount(1);
      await expect(row(d.other)).toBeVisible();

      // Verificar de novo (posse): o TXT certo passa o domínio para ativo.
      await page.goto(`/master/dominios?q=${tag}`);
      await stub("/__dns", { name: `_vexo-challenge.${d.verifying}`, type: "TXT", values: ["valor-errado"] });
      const verifying = row(d.verifying);
      await verifying.getByTestId("domain-recheck").click();
      await expect(verifying.getByTestId("domain-recheck-result")).toHaveText("O registro TXT foi encontrado com valor diferente.");
      expect((await query("select status from public.tenant_domains where domain = $1", [d.verifying])).rows[0].status).toBe("verifying");
      await stub("/__dns", { name: `_vexo-challenge.${d.verifying}`, type: "TXT", values: [`token-${tag}`] });
      await verifying.getByTestId("domain-recheck").click();
      await expect(verifying.getByTestId("domain-recheck-result")).toHaveText("Posse confirmada: o domínio passou para ativo.");
      expect((await query("select status from public.tenant_domains where domain = $1", [d.verifying])).rows[0].status).toBe("active");

      // Verificar de novo (Vercel): domínio no ar que a Vercel não conhece volta para "Não conectado"; depois de registrado e apontado, volta a "No ar" (o registro original da loja não é reescrito).
      const live = row(d.live);
      await live.getByTestId("domain-recheck").click();
      await expect(live.getByTestId("domain-recheck-result")).toHaveText("Estado na Vercel atualizado.");
      await expect(row(d.live)).toHaveAttribute("data-state", "not_connected");
      await stub("/vercel/v10/projects/p/domains", { name: d.live });
      await stub("/__vercel", { misconfigured: false, verified: true });
      await row(d.live).getByTestId("domain-recheck").click();
      // A mensagem do primeiro clique continua na linha: a prova é o estado gravado, não o texto.
      await expect
        .poll(async () => (await query("select vercel_domain_status from public.tenant_domains where domain = $1", [d.live])).rows[0].vercel_domain_status)
        .toBe("registered");
      await expect(row(d.live)).toHaveAttribute("data-state", "live");

      expect(errors.filter((message) => !message.startsWith("HTTP 3"))).toEqual([]);
    } finally {
      await cleanDomains(tid, otherTid, tag);
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
  });

  test("credencial recusada: a verificação diz isso com clareza e não mexe no estado", async ({ page }) => {
    test.setTimeout(120_000);
    await stub("/__reset", {});
    await stub("/__vercel", { mode: "noauth" });
    const { tid, otherTid } = await ids();
    const { tag, d } = await seedDomains(tid, otherTid);
    const managerId = await asRole(page, "MASTER");
    try {
      await page.goto(`/master/dominios?q=${d.live}`);
      const row = page.getByRole("main").getByTestId("master-domain-row");
      await row.getByTestId("domain-recheck").click();
      await expect(row.getByTestId("domain-recheck-result")).toHaveText("A credencial da Vercel não está configurada ou foi recusada neste ambiente; nada foi alterado no estado.");
    } finally {
      await cleanDomains(tid, otherTid, tag);
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
  });

  test("suporte lê a lista sem o botão e sem poder agir; lojista e visitante ficam fora", async ({ page, browser }) => {
    test.setTimeout(120_000);
    const { tid, otherTid } = await ids();
    const { tag, d } = await seedDomains(tid, otherTid);
    const managerId = await asRole(page, "SUPPORT_AGENT");
    try {
      await page.goto(`/master/dominios?q=${tag}`);
      const main = page.getByRole("main");
      await expect(main.getByTestId("master-domain-row")).toHaveCount(5);
      await expect(main.getByTestId("domain-recheck")).toHaveCount(0);

      const ownerContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
      const ownerPage = await ownerContext.newPage();
      try {
        await login(ownerPage);
        await ownerPage.goto("/master/dominios");
        await expect(ownerPage).toHaveURL(/\/painel/);
        expect(await ownerPage.content()).not.toContain(d.live);
      } finally {
        await ownerContext.close();
      }
      const guestContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
      const guestPage = await guestContext.newPage();
      try {
        await guestPage.goto("/master/dominios");
        await expect(guestPage).toHaveURL(/\/login/);
      } finally {
        await guestContext.close();
      }
    } finally {
      await cleanDomains(tid, otherTid, tag);
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
  });

  test("axe AA, claro e escuro", async ({ page }, info) => {
    test.setTimeout(120_000);
    const { tid, otherTid } = await ids();
    const { tag } = await seedDomains(tid, otherTid);
    const managerId = await asRole(page, "MASTER");
    try {
      await page.goto(`/master/dominios?q=${tag}`);
      await expect(page.getByRole("main").getByTestId("master-domain-row")).toHaveCount(5);
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
        await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation instanceof CSSTransition).map((animation) => animation.finished.catch(() => undefined))));
        await visual(page, info, `master-dominios-${scheme}`);
        const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
        expect(results.violations.map((violation) => `${scheme} ${violation.id}: ${violation.nodes[0]?.target.join(" ")}`)).toEqual([]);
      }
    } finally {
      await cleanDomains(tid, otherTid, tag);
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
  });
});
