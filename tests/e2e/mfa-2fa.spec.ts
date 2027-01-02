import AxeBuilder from "@axe-core/playwright";
import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

import { localAuthAdmin } from "./local-auth-mail";
import { hydrated, query } from "./local-commerce";
import { freshTotp } from "./mfa-totp";

/**
 * K2+K11 — 2FA por aplicativo autenticador (TOTP), códigos de recuperação e sessões ativas, no Supabase local
 * descartável. O teste age como o aplicativo (calcula o código pelo segredo mostrado na tela). A tabela dos códigos e as
 * funções vêm do rascunho supabase/migrations/20270102123000_mfa.sql, aplicado pelo runner quando E2E_APPLY_SQL_DRAFTS=1; sem ele os cenários
 * que dependem dele são pulados e o cenário "sem a janela" roda no lugar. Para o master, a exigência do 2FA é ligada só
 * aqui, pelo cookie de laboratório `os_e2e_mfa` (aceito apenas no Supabase descartável): os demais testes do master seguem
 * como sempre.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const PASSWORD = "Synthetic-mfa-A9!";
const SIGNED_IN = /\/(painel|cadastro|master)/;
const draftApplied = async () => Boolean((await query("select to_regclass('public.mfa_recovery_codes') is not null as ok")).rows[0].ok);
const NEEDS_DRAFT = "Rascunho supabase/migrations/20270102123000_mfa.sql não aplicado (E2E_APPLY_SQL_DRAFTS=1 só nas partes do supabase-http).";

async function newUser(kind: "owner" | "master") {
  const email = `${kind}-${randomBytes(6).toString("hex")}@example.test`;
  const created = await localAuthAdmin().auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  expect(created.error).toBeNull();
  const userId = created.data.user!.id;
  if (kind === "owner") {
    const nonce = randomBytes(4).toString("hex");
    await query("select (public.create_tenant($1, $2)).id as id", [`Dois fatores ${nonce}`, `dois-fatores-${nonce}`], userId);
    await query("update public.tenants set onboarding_completed_at = now() where created_by = $1", [userId]);
  } else {
    await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do nothing", [userId]);
  }
  return { email, userId };
}

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  const main = page.getByRole("main");
  await main.getByLabel("E-mail", { exact: true }).fill(email);
  await main.getByLabel("Senha", { exact: true }).fill(PASSWORD);
  const button = main.getByRole("button", { name: "Entrar na Only Seller", exact: true });
  await hydrated(button);
  await button.click();
  // Só segue quando o login terminou (o destino varia: painel, cadastro, master ou a verificação do 2FA).
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

const requireMasterMfa = (page: Page) => page.context().addCookies([{ name: "os_e2e_mfa", value: "on", url: new URL(test.info().project.use.baseURL ?? "http://127.0.0.1:3100").origin }]);

const SCHEMES = ["light", "dark"] as const;

/** O tema segue a preferência do sistema: o teste alterna pela mídia emulada e espera a página assumir o tema. */
async function inScheme(page: Page, scheme: (typeof SCHEMES)[number]) {
  await page.emulateMedia({ colorScheme: scheme });
  await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
  // O `body` anima a troca de cor (--dur-enter): o axe lido no meio dela vê um cinza intermediário (#656565 sob #a3a3a3 deu 2,31:1).
  // Espera as transições de cor terminarem, para medir o contraste final; `getAnimations()` já força o estilo da troca.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation instanceof CSSTransition).map((animation) => animation.finished.catch(() => undefined))));
}

/** Captura claro e escuro (só quando K2_SHOTS aponta uma pasta). */
async function shot(page: Page, name: string) {
  const dir = process.env.K2_SHOTS;
  if (!dir) return;
  for (const scheme of SCHEMES) {
    await inScheme(page, scheme);
    await page.screenshot({ path: `${dir}/${test.info().project.name}-${scheme}-${name}.png`, fullPage: true });
  }
  await inScheme(page, "light");
}

async function expectNoAxeViolations(page: Page) {
  for (const scheme of SCHEMES) {
    await inScheme(page, scheme);
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(results.violations.map((violation) => `${scheme} ${violation.id}: ${violation.nodes[0]?.target.join(" ")}`)).toEqual([]);
  }
  await inScheme(page, "light");
}

/** Ativa o 2FA pela tela (onde a pessoa estiver) e devolve o segredo e os códigos de recuperação. */
async function enroll(page: Page, offset: 0 | 1 = 0) {
  const main = page.getByRole("main");
  const start = main.getByTestId("mfa-enroll-start");
  await hydrated(start);
  await start.click();
  const secret = (await main.getByTestId("mfa-secret").innerText()).trim();
  await expect(main.getByRole("img", { name: "QR code para o aplicativo autenticador" })).toBeVisible();
  await main.getByLabel("Código do aplicativo", { exact: true }).fill(await freshTotp(secret, offset));
  await main.getByTestId("mfa-enroll-confirm").click();
  await expect(main.getByTestId("mfa-enroll-done")).toBeVisible({ timeout: 20_000 });
  const codes = await main.getByTestId("mfa-recovery-codes").locator("li").allInnerTexts();
  return { secret, codes };
}

test.describe("2FA TOTP", () => {
  test.beforeEach(async () => {
    await query("delete from public.rate_limit_counters where key like 'mfa:attempt:%' or key like 'authlock:%' or key like 'auth:%'");
  });

  test("lojista ativa o 2FA, recebe 10 códigos com hash e passa a digitar o código a cada entrada", async ({ page }) => {
    test.skip(!(await draftApplied()), NEEDS_DRAFT);
    const { email, userId } = await newUser("owner");
    await signIn(page, email);
    await expect(page).toHaveURL(SIGNED_IN);

    await page.goto("/painel/configuracoes/seguranca");
    const main = page.getByRole("main");
    await expect(main.getByTestId("mfa-status")).toContainText("Opcional");
    await shot(page, "seguranca-sem-2fa");

    // Código errado não ativa nada.
    const start = main.getByTestId("mfa-enroll-start");
    await hydrated(start);
    await start.click();
    await expect(main.getByTestId("mfa-enroll-step-2")).toBeVisible();
    await shot(page, "ativar-qr");
    await main.getByLabel("Código do aplicativo", { exact: true }).fill("000000");
    await main.getByTestId("mfa-enroll-confirm").click();
    await expect(main.getByTestId("mfa-enroll-error")).toContainText("Código inválido");
    expect((await query("select count(*)::int as n from auth.mfa_factors where user_id = $1 and status = 'verified'", [userId])).rows[0].n).toBe(0);

    // Código certo ativa e mostra os códigos de recuperação uma vez.
    const secret = (await main.getByTestId("mfa-secret").innerText()).trim();
    await main.getByLabel("Código do aplicativo", { exact: true }).fill(await freshTotp(secret, 0));
    await main.getByTestId("mfa-enroll-confirm").click();
    await expect(main.getByTestId("mfa-enroll-done")).toBeVisible({ timeout: 20_000 });
    const codes = await main.getByTestId("mfa-recovery-codes").locator("li").allInnerTexts();
    expect(codes).toHaveLength(10);
    await shot(page, "codigos-de-recuperacao");
    await expectNoAxeViolations(page);

    // No banco: só hash e sal, nenhum código em texto; o fator está verificado.
    const stored = await query("select salt, code_hash, used_at from public.mfa_recovery_codes where user_id = $1", [userId]);
    expect(stored.rows).toHaveLength(10);
    for (const row of stored.rows) {
      expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.used_at).toBeNull();
      for (const code of codes) expect(JSON.stringify(row)).not.toContain(code.replace("-", ""));
    }
    expect((await query("select count(*)::int as n from auth.mfa_factors where user_id = $1 and status = 'verified'", [userId])).rows[0].n).toBe(1);
    expect((await query("select count(*)::int as n from public.audit_logs where actor_user_id = $1 and action = 'MFA_ENROLLED'", [userId])).rows[0].n).toBe(1);

    // Nova sessão: a senha sozinha não abre o painel; o código abre.
    const other = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
    const second = await other.newPage();
    await signIn(second, email);
    await expect(second).toHaveURL(/\/2fa\/verificar/);
    await second.goto("/painel");
    await expect(second).toHaveURL(/\/2fa\/verificar/);
    const verify = second.getByRole("main");
    await verify.getByLabel("Código do aplicativo", { exact: true }).fill("123456");
    await verify.getByRole("button", { name: "Entrar", exact: true }).click();
    await expect(verify.getByTestId("mfa-verify-error")).toContainText("Código inválido");
    await shot(second, "verificar-erro");
    await expectNoAxeViolations(second);
    await verify.getByLabel("Código do aplicativo", { exact: true }).fill(await freshTotp(secret, 1));
    await verify.getByRole("button", { name: "Entrar", exact: true }).click();
    await expect(second).toHaveURL(/\/(painel|cadastro)/, { timeout: 20_000 });
    await second.goto("/painel");
    await expect(second).toHaveURL(/\/painel/);
    await other.close();
  });

  test("perdeu o aparelho: o código de recuperação entra uma vez e remove o 2FA (não serve de novo)", async ({ page }) => {
    test.skip(!(await draftApplied()), NEEDS_DRAFT);
    const { email, userId } = await newUser("owner");
    await signIn(page, email);
    await page.goto("/painel/configuracoes/seguranca");
    const { codes } = await enroll(page);

    const other = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
    const second = await other.newPage();
    await signIn(second, email);
    await expect(second).toHaveURL(/\/2fa\/verificar/);
    const main = second.getByRole("main");
    await main.getByTestId("mfa-toggle-recovery").click();
    await shot(second, "recuperacao");
    await main.getByLabel("Código de recuperação", { exact: true }).fill("AAAAA-BBBBB");
    await main.getByRole("button", { name: "Usar código de recuperação", exact: true }).click();
    await expect(main.getByTestId("mfa-recovery-error")).toContainText("inválido ou já usado");

    await main.getByLabel("Código de recuperação", { exact: true }).fill(codes[0]!.toLowerCase());
    await main.getByRole("button", { name: "Usar código de recuperação", exact: true }).click();
    await expect(second).toHaveURL(/\/(painel|cadastro)/, { timeout: 20_000 });
    expect((await query("select count(*)::int as n from auth.mfa_factors where user_id = $1", [userId])).rows[0].n).toBe(0);
    expect((await query("select count(*)::int as n from public.mfa_recovery_codes where user_id = $1", [userId])).rows[0].n).toBe(0);
    expect((await query("select count(*)::int as n from public.audit_logs where actor_user_id = $1 and action = 'MFA_RECOVERY_USED'", [userId])).rows[0].n).toBe(1);

    // A sessão que ativou o 2FA foi encerrada junto.
    await page.goto("/painel");
    await expect(page).toHaveURL(/\/login/);
    await other.close();
  });

  test("lojista gera novos códigos e desativa com um código do aplicativo", async ({ page }) => {
    test.skip(!(await draftApplied()), NEEDS_DRAFT);
    const { email, userId } = await newUser("owner");
    await signIn(page, email);
    await page.goto("/painel/configuracoes/seguranca");
    const { secret, codes } = await enroll(page);
    await page.goto("/painel/configuracoes/seguranca");
    const main = page.getByRole("main");
    await expect(main.getByTestId("mfa-status")).toContainText("Ativa");
    await shot(page, "seguranca-com-2fa");
    await expectNoAxeViolations(page);

    const regenerate = main.getByTestId("mfa-regenerate-form");
    await hydrated(regenerate.getByRole("button", { name: "Gerar novos códigos", exact: true }));
    await regenerate.getByLabel("Código do aplicativo", { exact: true }).fill(await freshTotp(secret, 1));
    await regenerate.getByRole("button", { name: "Gerar novos códigos", exact: true }).click();
    await expect(regenerate.getByTestId("mfa-regenerated")).toBeVisible({ timeout: 20_000 });
    const renewed = await regenerate.getByTestId("mfa-recovery-codes").locator("li").allInnerTexts();
    expect(renewed).toHaveLength(10);
    expect(renewed.filter((code) => codes.includes(code))).toEqual([]);

    const disable = main.getByTestId("mfa-disable-form");
    await disable.getByLabel("Código do aplicativo", { exact: true }).fill(await freshTotp(secret, 0));
    await disable.getByRole("button", { name: "Desativar", exact: true }).click();
    await expect(page).toHaveURL(/2fa=desativado/, { timeout: 20_000 });
    expect((await query("select count(*)::int as n from auth.mfa_factors where user_id = $1", [userId])).rows[0].n).toBe(0);
    expect((await query("select count(*)::int as n from public.mfa_recovery_codes where user_id = $1", [userId])).rows[0].n).toBe(0);
  });

  test("após 10 tentativas de código em 5 minutos (a da ativação conta), a conta espera", async ({ page }) => {
    test.skip(!(await draftApplied()), NEEDS_DRAFT);
    const { email } = await newUser("owner");
    await signIn(page, email);
    await page.goto("/painel/configuracoes/seguranca");
    await enroll(page);
    const other = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
    const second = await other.newPage();
    await signIn(second, email);
    const main = second.getByRole("main");
    const field = main.getByLabel("Código do aplicativo", { exact: true });
    const submit = main.getByRole("button", { name: "Entrar", exact: true });
    await hydrated(submit);
    // A ativação já gastou 1 das 10 tentativas da janela.
    for (let attempt = 0; attempt < 9; attempt += 1) {
      await field.fill("000000");
      await submit.click();
      // O formulário é limpo quando a resposta do servidor chega: só então vale enviar o próximo.
      await expect(field).toHaveValue("");
      await expect(main.getByTestId("mfa-verify-error")).toContainText("Código inválido");
    }
    await field.fill("000000");
    await submit.click();
    await expect(field).toHaveValue("");
    await expect(main.getByTestId("mfa-verify-error")).toContainText("Muitas tentativas");
    await other.close();
  });

  test("master: sem fator é levado a ativar; depois, cada entrada exige o código e não há como desativar", async ({ page }) => {
    test.skip(!(await draftApplied()), NEEDS_DRAFT);
    await requireMasterMfa(page);
    const { email } = await newUser("master");
    await signIn(page, email);
    await expect(page).toHaveURL(/\/2fa\/ativar/, { timeout: 20_000 });
    await page.goto("/master/lojas");
    await expect(page).toHaveURL(/\/2fa\/ativar/);
    await shot(page, "master-ativar");
    const { secret } = await enroll(page);
    await expectNoAxeViolations(page);
    await page.getByRole("main").getByTestId("mfa-codes-saved").check();
    await page.getByRole("main").getByTestId("mfa-enroll-continue").click();
    await expect(page).toHaveURL(/\/master$/, { timeout: 20_000 });
    await expect(page.locator("[data-master]")).toBeVisible();

    await page.goto("/master/seguranca");
    const main = page.getByRole("main");
    await expect(main.getByTestId("mfa-status")).toContainText("Ativa");
    await expect(main.getByTestId("mfa-disable-form")).toHaveCount(0);
    await shot(page, "master-seguranca");
    await expectNoAxeViolations(page);

    // Nova sessão: senha certa, mas /master só abre depois do código.
    const other = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
    await other.addCookies(await page.context().cookies().then((all) => all.filter((cookie) => cookie.name === "os_e2e_mfa")));
    const second = await other.newPage();
    await signIn(second, email);
    await expect(second).toHaveURL(/\/2fa\/verificar/);
    await second.goto("/master/lojas");
    await expect(second).toHaveURL(/\/2fa\/verificar/);
    const verify = second.getByRole("main");
    await verify.getByLabel("Código do aplicativo", { exact: true }).fill(await freshTotp(secret, 1));
    await verify.getByRole("button", { name: "Entrar", exact: true }).click();
    await expect(second).toHaveURL(/\/master/, { timeout: 20_000 });
    await second.goto("/master/lojas");
    await expect(second.locator("[data-master]")).toBeVisible();
    await other.close();
  });

  test("sessões ativas: lista as da conta, marca a atual e 'Encerrar as outras' derruba só as outras", async ({ page }) => {
    test.skip(!(await draftApplied()), NEEDS_DRAFT);
    const { email } = await newUser("owner");
    await signIn(page, email);
    const other = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
    const second = await other.newPage();
    await signIn(second, email);
    await expect(second).toHaveURL(SIGNED_IN);

    await page.goto("/painel/configuracoes/seguranca");
    const panel = page.getByRole("main").getByTestId("sessions-panel");
    await expect(panel.locator("li")).toHaveCount(2);
    await expect(panel.locator('li[data-current="true"]')).toHaveCount(1);
    await shot(page, "sessoes");
    const end = panel.getByTestId("sessions-end-others");
    await hydrated(end);
    await end.click();
    await expect(panel.getByTestId("sessions-status")).toContainText("encerradas", { timeout: 20_000 });
    await expect(panel.locator("li")).toHaveCount(1);

    await second.goto("/painel");
    await expect(second).toHaveURL(/\/login/);
    await page.goto("/painel/configuracoes/seguranca");
    await expect(page).toHaveURL(/seguranca/);
    await other.close();
  });

  test("sem a janela de migrations (sem o rascunho): master entra com aviso e o lojista vê 'disponível depois'", async ({ page }) => {
    test.skip(await draftApplied(), "Com o rascunho aplicado, o caminho completo é o dos outros cenários.");
    await requireMasterMfa(page);
    const master = await newUser("master");
    await signIn(page, master.email);
    await expect(page).toHaveURL(/\/master/, { timeout: 20_000 });
    await expect(page.getByRole("main").getByTestId("master-2fa-degraded")).toBeVisible();
    await page.goto("/master/seguranca");
    await expect(page.getByRole("main").getByTestId("mfa-unavailable")).toBeVisible();
  });
});
