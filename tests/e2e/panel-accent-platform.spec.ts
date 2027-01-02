import AxeBuilder from "@axe-core/playwright";
import { createClient } from "@supabase/supabase-js";
import { expect, test, type Page } from "@playwright/test";

import { hexToTriplet, presetPalette, type AccentPresetId } from "../../features/theme/accent";
import { hydrated, login, query } from "./local-commerce";

/**
 * JON-266 J-1 — paleta de destaque PADRÃO da plataforma: o MASTER define, quem ainda não escolheu a própria herda,
 * a escolha da pessoa sempre vence. Supabase local descartável. A tabela `platform_settings` é um rascunho para a
 * janela (supabase/migrations/20270102121000_platform_settings.sql, NÃO está em supabase/migrations): o runner do e2e
 * (run-local-supabase-e2e.mjs, `E2E_SQL_DRAFTS`) a aplica no banco descartável antes dos testes. O comportamento SEM a
 * tabela (o estado real até a janela) é coberto em tests/unit/platform-accent.test.ts.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const roleEmail = (role: string) => (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>)[role]!;
const shell = (page: Page) => page.locator("[data-panel]");
const masterShell = (page: Page) => page.locator("[data-master]");

/** O rascunho da tabela só existe quando o runner foi ligado com E2E_APPLY_SQL_DRAFTS=1 (partes do supabase-http). */
const tableExists = async () => Boolean((await query("select to_regclass('public.platform_settings') is not null as ok")).rows[0].ok);
const NEEDS_DRAFT = "Rascunho supabase/migrations/20270102121000_platform_settings.sql não aplicado (E2E_APPLY_SQL_DRAFTS=1 só nas partes do supabase-http).";

const clearSettings = () => query("delete from public.platform_settings");
const userId = async (email: string) => (await query("select id from auth.users where email = $1", [email])).rows[0].id as string;
const makeAdmin = (id: string, role: "MASTER" | "SUPPORT_AGENT") =>
  query("insert into public.platform_admins (user_id, role) values ($1, $2) on conflict (user_id) do update set role = $2", [id, role]);
const dropAdmin = (id: string) => query("delete from public.platform_admins where user_id = $1", [id]);

async function shot(page: Page, name: string) {
  const dir = process.env.J1_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-${name}.png`, fullPage: true });
}

/** Cor de destaque que a tela está usando agora, conferida com a paleta pronta do tema atual. */
async function expectAccentPalette(page: Page, id: AccentPresetId) {
  const theme = (await page.evaluate(() => document.documentElement.dataset.theme)) as "light" | "dark";
  const value = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim());
  expect(value, `${id} no tema ${theme}`).toBe(hexToTriplet(presetPalette(id)[theme].accent));
}

async function setDefault(page: Page, area: "painel" | "master", value: AccentPresetId) {
  const form = page.getByRole("main").locator(`[data-testid="platform-accent-${area}"]`);
  await hydrated(form.locator("select"));
  await form.locator("select").selectOption(value);
  await form.locator(`[data-testid="platform-accent-${area}-save"]`).click();
  await expect(form.locator(`[data-testid="platform-accent-${area}-status"]`)).toContainText("Paleta padrão salva", { timeout: 15_000 });
  // A mensagem do salvamento ANTERIOR continua na tela (o formulário é o mesmo), então ela sozinha não prova que ESTE
  // salvamento terminou: quem recarregava logo em seguida (passo 6) podia ler o valor velho. A prova é o valor gravado.
  await expect
    .poll(async () => (await query("select value from public.platform_settings where key = $1", [`default_accent_${area}`])).rows[0]?.value, { message: `o padrão de ${area} foi gravado como ${value}` })
    .toBe(value);
}

async function pickAndSave(page: Page, choice: string) {
  const main = page.getByRole("main");
  const option = main.locator(`[data-testid="accent-option-${choice}"]`);
  await hydrated(option.locator("input"));
  await option.click();
  await main.locator('[data-testid="accent-save"]').click();
  await expect(shell(page)).toHaveAttribute("data-accent", choice, { timeout: 15_000 });
}

test.describe("paleta padrão da plataforma", () => {
  test("sem a tabela (réplica da janela, produção + 39 migrations): o master vê o aviso, nada quebra e tudo fica no vermelho", async ({ page, browser }) => {
    test.setTimeout(180_000);
    test.skip(await tableExists(), "A tabela existe neste banco; o estado real da janela só se prova onde o rascunho não foi aplicado.");
    const managerId = await userId(roleEmail("MANAGER"));
    await login(page, roleEmail("MANAGER"));
    await makeAdmin(managerId, "MASTER");
    let operator: Page | null = null;
    try {
      await page.goto("/master/configuracoes");
      await expect(masterShell(page)).toHaveAttribute("data-accent", "red");
      // O master tenta salvar: o aviso diz que depende da janela, sem erro de servidor.
      const form = page.getByRole("main").locator('[data-testid="platform-accent-painel"]');
      await hydrated(form.locator("select"));
      await form.locator("select").selectOption("blue");
      await form.locator('[data-testid="platform-accent-painel-save"]').click();
      await expect(form.locator('[data-testid="platform-accent-painel-status"]')).toContainText("janela de migration", { timeout: 15_000 });
      await page.reload();
      await expect(masterShell(page)).toHaveAttribute("data-accent", "red");
      await expect(page.getByRole("main").locator('[data-testid="platform-accent-painel"] select')).toHaveValue("red");
      // O painel do lojista, sem escolha própria, segue no vermelho Only Seller.
      const context = await browser.newContext();
      operator = await context.newPage();
      await login(operator, roleEmail("OPERATOR"));
      await operator.goto("/painel/configuracoes/painel");
      await expect(shell(operator)).toHaveAttribute("data-accent", "red");
      await expectAccentPalette(operator, "red");
    } finally {
      await operator?.context().close();
      await dropAdmin(managerId);
    }
  });

  test("o MASTER define a padrão; quem não escolheu herda; a escolha da pessoa vence; outro navegador da mesma pessoa herda", async ({ page, browser }) => {
    test.skip(!(await tableExists()), NEEDS_DRAFT);
    test.setTimeout(300_000);
    await clearSettings();
    const managerId = await userId(roleEmail("MANAGER"));
    await login(page, roleEmail("MANAGER"));
    await makeAdmin(managerId, "MASTER");
    const others: Page[] = [];
    try {
      // 1) O master define: painel do lojista = azul; master = verde.
      await page.goto("/master/configuracoes");
      await setDefault(page, "painel", "blue");
      await setDefault(page, "master", "green");
      await shot(page, "master-padrao-plataforma");
      expect((await query("select key, value from public.platform_settings order by key")).rows).toEqual([
        { key: "default_accent_master", value: "green" },
        { key: "default_accent_painel", value: "blue" },
      ]);
      // Auditoria: quem mudou e o que mudou, sem loja (configuração global).
      const audit = await query("select action, after->>'value' as value, tenant_id from public.audit_logs where resource_type = 'platform_setting' and resource_id = 'default_accent_painel' order by created_at desc limit 1");
      expect(audit.rows).toEqual([{ action: "PLATFORM_SETTING_SET", value: "blue", tenant_id: null }]);

      // 2) O master (sem cookie de master) herda a padrão do master, não a do painel. A tela acompanha sem recarregar
      //    (o seletor da própria cor passa a marcar o verde) e o cartão do padrão leva o selo "Padrão".
      await expect(masterShell(page)).toHaveAttribute("data-accent", "green");
      await expect(page.getByRole("main").locator('[data-testid="accent-option-green"] input')).toBeChecked();
      await page.reload();
      await expect(masterShell(page)).toHaveAttribute("data-accent", "green");
      await expectAccentPalette(page, "green");
      await expect(page.getByRole("main").locator('[data-testid="accent-option-green"]')).toContainText("Padrão");

      // 3) Lojista que nunca escolheu (OPERATOR, outro navegador) entra no azul definido pela plataforma.
      const ctx = await browser.newContext();
      const operator = await ctx.newPage();
      others.push(operator);
      await login(operator, roleEmail("OPERATOR"));
      await expect(shell(operator)).toHaveAttribute("data-accent", "blue");
      await expectAccentPalette(operator, "blue");
      await operator.goto("/painel/configuracoes/painel");
      await expect(operator.getByRole("main").locator('[data-testid="accent-option-blue"]')).toContainText("Padrão");
      await expect(operator.getByRole("main").locator('[data-testid="accent-option-red"]')).not.toContainText("Padrão");
      await shot(operator, "lojista-herda-padrao-azul");

      // 4) O lojista troca a própria (rosa): vale, e uma nova mudança da padrão NÃO mexe nela.
      await pickAndSave(operator, "pink");
      await setDefault(page, "painel", "orange");
      await operator.reload();
      await expect(shell(operator)).toHaveAttribute("data-accent", "pink");

      // 5) Outro lojista que nunca escolheu (dono) já vê a laranja; e o mesmo OPERATOR em outro navegador (sem a cópia local)
      //    volta a herdar a padrão: a escolha é por pessoa e por navegador.
      const ctx2 = await browser.newContext();
      const owner = await ctx2.newPage();
      others.push(owner);
      await login(owner);
      await expect(shell(owner)).toHaveAttribute("data-accent", "orange");
      const ctx3 = await browser.newContext();
      const operatorAgain = await ctx3.newPage();
      others.push(operatorAgain);
      await login(operatorAgain, roleEmail("OPERATOR"));
      await expect(shell(operatorAgain)).toHaveAttribute("data-accent", "orange");

      // 6) Voltar a padrão ao vermelho Only Seller é só gravar 'red'.
      await setDefault(page, "painel", "red");
      await owner.reload();
      await expect(shell(owner)).toHaveAttribute("data-accent", "red");
    } finally {
      await Promise.all(others.map((p) => p.context().close()));
      await dropAdmin(managerId);
      await clearSettings();
      await page.context().clearCookies({ name: /^os_accent_/ });
    }
  });

  test("permissões: suporte vê em leitura e não grava; lojista não grava; valor e chave fora da lista são recusados pelo banco", async ({ page }) => {
    test.skip(!(await tableExists()), NEEDS_DRAFT);
    test.setTimeout(240_000);
    await clearSettings();
    const managerId = await userId(roleEmail("MANAGER"));
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
    const password = process.env.E2E_OWNER_PASSWORD!;
    const as = async (email: string) => {
      const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
      const { error } = await client.auth.signInWithPassword({ email, password });
      expect(error).toBeNull();
      return client;
    };
    const write = (client: Awaited<ReturnType<typeof as>>, value = "blue") => client.from("platform_settings").upsert({ key: "default_accent_painel", value }, { onConflict: "key" });

    // Lojista (OPERATOR, não é da equipe): lê, mas não grava.
    const merchant = await as(roleEmail("OPERATOR"));
    expect((await write(merchant)).error?.code).toBe("42501");
    expect((await merchant.from("platform_settings").select("key")).error).toBeNull();

    await login(page, roleEmail("MANAGER"));
    try {
      // Suporte: a tela mostra só leitura e o banco recusa.
      await makeAdmin(managerId, "SUPPORT_AGENT");
      const support = await as(roleEmail("MANAGER"));
      expect((await write(support)).error?.code).toBe("42501");
      await page.goto("/master/configuracoes");
      const main = page.getByRole("main");
      await expect(main.locator('[data-testid="platform-accent-readonly"]')).toBeVisible();
      await expect(main.locator('[data-testid="platform-accent-painel"]')).toHaveCount(0);

      // MASTER: grava pelo cliente com RLS, e o banco recusa valor ou chave fora da lista mesmo assim.
      await makeAdmin(managerId, "MASTER");
      const master = await as(roleEmail("MANAGER"));
      expect((await write(master, "blue")).error).toBeNull();
      expect((await write(master, "Roxo!")).error?.code).toBe("23514");
      expect((await master.from("platform_settings").upsert({ key: "qualquer_coisa", value: "blue" }, { onConflict: "key" })).error?.code).toBe("23514");
      // Nenhum papel apaga (voltar ao padrão é gravar 'red').
      await master.from("platform_settings").delete().eq("key", "default_accent_painel");
      expect((await query("select value from public.platform_settings where key = 'default_accent_painel'")).rows).toEqual([{ value: "blue" }]);
      // Quem gravou fica registrado pelo banco, não pelo cliente.
      expect((await query("select updated_by from public.platform_settings where key = 'default_accent_painel'")).rows[0].updated_by).toBe(managerId);
    } finally {
      await dropAdmin(managerId);
      await clearSettings();
    }
  });

  test("axe AA nos dois temas na tela do master com os controles da paleta padrão", async ({ page }, info) => {
    test.skip(!(await tableExists()), NEEDS_DRAFT);
    test.skip(info.project.name !== "chromium", "Uma rodada basta: os controles são os mesmos nos 3 perfis.");
    const managerId = await userId(roleEmail("MANAGER"));
    await login(page, roleEmail("MANAGER"));
    await makeAdmin(managerId, "MASTER");
    try {
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/master/configuracoes");
        await expect(page.getByRole("main").locator('[data-testid="platform-accent-painel"]')).toBeVisible();
        await page.waitForLoadState("networkidle");
        await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
        const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
        expect(results.violations.map((v) => `${scheme}: ${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`), scheme).toEqual([]);
      }
    } finally {
      await dropAdmin(managerId);
    }
  });
});
