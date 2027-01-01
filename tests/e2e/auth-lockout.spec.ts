import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

import { localAuthAdmin, localAuthEmail } from "./local-auth-mail";
import { hydrated, login, query } from "./local-commerce";

/**
 * K0 — bloqueio por senhas erradas e recuperação por código (Supabase local
 * descartável, Mailpit). Cobre: a 3ª senha errada bloqueia (mesma mensagem,
 * sem hora); a senha certa é negada durante o bloqueio; "Redefinir senha"
 * aparece; o código de 6 dígitos troca a senha, desbloqueia e derruba as
 * outras sessões; 3 códigos errados invalidam o código; código vencido; e o
 * MASTER desbloqueia pelo painel (suporte só vê).
 */
const PASSWORD = "Synthetic-before-A9!";
const NEW_PASSWORD = "Synthetic-after-B8!";
// A loja sintética não tem trial: o login bem-sucedido cai em /cadastro; o que importa é sair de /login.
const SIGNED_IN = /\/(painel|cadastro)/;

test.describe("K0: bloqueio de login e recuperação por código", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1" || process.env.E2E_EMAIL_CONFIRMATION !== "1", "Requires isolated Auth and local Mailpit.");

  test.beforeEach(async () => {
    // Todos os cenários saem do mesmo IP local: zera só os contadores do bloqueio e da recuperação.
    await query("delete from public.rate_limit_counters where key like 'authlock:%' or key like 'authrec:%' or key like 'auth:password_reset:%'");
  });

  async function owner() {
    const email = `owner-${randomBytes(6).toString("hex")}@example.test`;
    const created = await localAuthAdmin().auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    expect(created.error).toBeNull();
    const nonce = randomBytes(4).toString("hex");
    const tenant = await query("select (public.create_tenant($1, $2)).id as id", [`Bloqueio ${nonce}`, `bloqueio-${nonce}`], created.data.user!.id);
    return { email, userId: created.data.user!.id, tenantId: tenant.rows[0].id as string };
  }

  /** Ids das mensagens que já existem para o endereço (o Mailpit guarda as de rodadas anteriores). */
  async function knownMailIds(email: string): Promise<string[]> {
    const result = (await fetch(`${process.env.E2E_MAIL_API_URL!.replace(/\/$/, "")}/api/v1/messages`).then((response) => response.json())) as { messages: { ID: string; To: { Address: string }[] }[] };
    return result.messages.filter((message) => message.To.some((recipient) => recipient.Address === email)).map((message) => message.ID);
  }

  async function submitLogin(page: Page, email: string, password: string) {
    await page.goto("/login");
    const main = page.getByRole("main");
    await main.getByLabel("E-mail", { exact: true }).fill(email);
    await main.getByLabel("Senha", { exact: true }).fill(password);
    const button = main.getByRole("button", { name: "Entrar na Only Seller", exact: true });
    await hydrated(button);
    await button.click();
  }

  async function requestCode(page: Page, email: string) {
    await page.goto("/recuperar-senha");
    const main = page.getByRole("main");
    await main.getByLabel("E-mail", { exact: true }).fill(email);
    const button = main.getByRole("button", { name: "Enviar código", exact: true });
    await hydrated(button);
    await button.click();
    await expect(main.getByTestId("recovery-code-step")).toBeVisible();
  }

  async function submitCode(page: Page, code: string, password = NEW_PASSWORD) {
    const main = page.getByRole("main");
    await main.getByLabel("Código de 6 dígitos", { exact: true }).fill(code);
    await main.getByLabel("Nova senha", { exact: true }).fill(password);
    await main.getByLabel("Confirme a nova senha", { exact: true }).fill(password);
    await main.getByRole("button", { name: "Salvar nova senha", exact: true }).click();
  }

  /** O Auth só aceita novo e-mail de recuperação depois do intervalo mínimo; o teste recua o envio anterior em vez de esperar. */
  async function allowNewSend(userId: string) {
    await query("update auth.users set recovery_sent_at = now() - interval '5 minutes' where id = $1", [userId]);
  }

  /** Envia um código que o servidor vai recusar e espera a resposta (o formulário é limpo quando ela chega). */
  async function submitWrongCode(page: Page, code: string) {
    await submitCode(page, code);
    await expect(page.getByRole("main").getByLabel("Código de 6 dígitos", { exact: true })).toHaveValue("");
  }

  test("3ª senha errada bloqueia; código de e-mail troca a senha, desbloqueia e derruba a outra sessão", async ({ page, browser }) => {
    test.setTimeout(180000);
    const { email } = await owner();

    // Outra sessão já aberta (será derrubada pela troca de senha).
    const otherContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const other = await otherContext.newPage();
    await submitLogin(other, email, PASSWORD);
    await expect(other).toHaveURL(SIGNED_IN);

    const alert = page.getByRole("main").getByRole("alert");
    await submitLogin(page, email, "errada-1");
    await expect(alert).toContainText(/e-mail ou senha inválidos/i);
    await submitLogin(page, email, "errada-2");
    await expect(alert).toContainText(/resta 1 tentativa/i);
    await submitLogin(page, email, "errada-3");
    await expect(alert).toContainText(/bloqueado temporariamente/i);
    await expect(alert).not.toContainText(/\d+\s*(min|h)/i);
    await expect(page.getByRole("main").getByRole("link", { name: "Redefinir senha" })).toBeVisible();

    // Durante o bloqueio, nem a senha certa entra — e a mensagem é a mesma.
    await submitLogin(page, email, PASSWORD);
    await expect(alert).toContainText(/bloqueado temporariamente/i);
    await expect(page).toHaveURL(/\/login/);

    await page.getByRole("main").getByRole("link", { name: "Redefinir senha" }).click();
    await expect(page).toHaveURL(/\/recuperar-senha$/);
    await requestCode(page, email);
    const message = await localAuthEmail(email);
    expect(message.code).toMatch(/^\d{6}$/);
    await submitCode(page, message.code!);
    await expect(page.getByRole("main").getByTestId("recovery-done")).toBeVisible();

    // A senha antiga não vale mais; a nova entra logo (a conta foi desbloqueada).
    await submitLogin(page, email, PASSWORD);
    await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
    await submitLogin(page, email, NEW_PASSWORD);
    await expect(page).toHaveURL(SIGNED_IN);

    // A sessão aberta antes da troca foi encerrada.
    await other.goto("/painel");
    await expect(other).toHaveURL(/\/login/);
    await otherContext.close();
  });

  test("3 códigos errados invalidam o código; o certo deixa de valer; um novo código funciona; código vencido é recusado", async ({ page }) => {
    test.setTimeout(180000);
    const { email, userId } = await owner();
    const main = page.getByRole("main");

    await requestCode(page, email);
    const first = await localAuthEmail(email);
    await submitWrongCode(page, "000000");
    await expect(main.getByRole("alert")).toContainText(/incorreto ou vencido/i);
    await submitWrongCode(page, "000001");
    await expect(main.getByRole("alert")).toContainText(/incorreto ou vencido/i);
    await submitCode(page, "000002");
    await expect(main.getByRole("alert")).toContainText(/invalidado/i);

    // O código certo do mesmo e-mail já não vale (mesmo em nova tentativa com a tela do código).
    await page.goto("/recuperar-senha");
    await expect(main.getByLabel("E-mail", { exact: true })).toBeVisible();
    await query("delete from public.rate_limit_counters where key like 'authrec:wait:%' or key like 'auth:password_reset:%'");
    await allowNewSend(userId);
    await requestCode(page, email);
    const reissued = await localAuthEmail(email, first.id);
    await submitCode(page, first.code!);
    await expect(main.getByRole("alert")).toContainText(/incorreto ou vencido|invalidado/i);

    // Um novo pedido (espera liberada) traz um código novo que funciona.
    await query("delete from public.rate_limit_counters where key like 'authrec:%' or key like 'auth:password_reset:%'");
    await allowNewSend(userId);
    await requestCode(page, email);
    const second = await localAuthEmail(email, [first.id, reissued.id]);
    await submitCode(page, second.code!);
    await expect(main.getByTestId("recovery-done")).toBeVisible();

    // Código vencido (10 min) é recusado com a mesma mensagem dos errados.
    await query("delete from public.rate_limit_counters where key like 'authrec:%' or key like 'auth:password_reset:%'");
    await allowNewSend(userId);
    await requestCode(page, email);
    const third = await localAuthEmail(email, [first.id, reissued.id, second.id]);
    await query("update auth.one_time_tokens set created_at = now() - interval '20 minutes' where user_id = $1", [userId]);
    await query("update auth.users set recovery_sent_at = now() - interval '20 minutes' where id = $1", [userId]);
    await submitCode(page, third.code!, "Synthetic-late-C7!");
    await expect(main.getByRole("alert")).toContainText(/incorreto ou vencido/i);
  });

  test("pedir outro código antes de 60 s mostra a espera; e-mail sem conta recebe a mesma resposta", async ({ page }) => {
    const main = page.getByRole("main");
    await requestCode(page, `ninguem-${randomBytes(6).toString("hex")}@example.test`);
    await expect(main.getByTestId("recovery-sent")).toContainText(/se o e-mail estiver cadastrado/i);
    await expect(main.getByTestId("recovery-resend")).toBeDisabled();
    await page.goto("/recuperar-senha");
    const { email } = await owner();
    await requestCode(page, email);
    await expect(main.getByTestId("recovery-sent")).toContainText(/se o e-mail estiver cadastrado/i);
    await expect(main.getByTestId("recovery-resend")).toBeDisabled();

    // De volta ao formulário dentro da espera: a tela diz quanto falta e oferece seguir com o código já enviado.
    await page.goto("/recuperar-senha");
    await main.getByLabel("E-mail", { exact: true }).fill(email);
    await main.getByRole("button", { name: "Enviar código", exact: true }).click();
    await expect(main.getByRole("alert")).toContainText(/aguarde \d+ s/i);
    await expect(main.getByTestId("recovery-have-code")).toBeVisible();
  });

  test("MASTER desbloqueia pelo painel; o suporte vê o bloqueio mas não o botão", async ({ page, browser }) => {
    test.setTimeout(180000);
    const { email, tenantId } = await owner();
    const manager = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const managerId = (await query("select id from auth.users where email = $1", [manager])).rows[0].id as string;

    const victim = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const victimPage = await victim.newPage();
    for (const attempt of ["a-1", "a-2", "a-3"]) await submitLogin(victimPage, email, attempt);
    await expect(victimPage.getByRole("main").getByRole("alert")).toContainText(/bloqueado temporariamente/i);

    try {
      await login(page, manager);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT') on conflict (user_id) do update set role = 'SUPPORT_AGENT'", [managerId]);
      await page.goto(`/master/lojas/${tenantId}`);
      const main = page.getByRole("main");
      await expect(main.getByTestId("owner-access-locked")).toContainText(/acesso bloqueado até/i);
      await expect(main.getByRole("button", { name: "Desbloquear acesso" })).toHaveCount(0);

      await query("update public.platform_admins set role = 'MASTER' where user_id = $1", [managerId]);
      await page.goto("/master/lojas");
      await expect(main.getByTestId("master-row-locked").first()).toBeVisible();

      await page.goto(`/master/lojas/${tenantId}`);
      const unlock = main.getByTestId("unlock-access").getByRole("button", { name: "Desbloquear acesso" });
      await hydrated(unlock);
      await unlock.click();
      await page.getByRole("dialog").getByRole("button", { name: "Desbloquear", exact: true }).click();
      await expect(main.getByTestId("owner-access-locked")).toHaveCount(0);

      // O proprietário volta a entrar com a senha certa.
      await submitLogin(victimPage, email, PASSWORD);
      await expect(victimPage).toHaveURL(SIGNED_IN);

      // /master/configuracoes mostra os números em leitura.
      await page.goto("/master/configuracoes");
      await expect(page.getByRole("main").getByTestId("master-config-rows").first()).toContainText("3");
    } finally {
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
      await victim.close();
    }
  });
  test("logado: troca a senha com a senha atual (master) e com o código por e-mail; restaura depois", async ({ page, browser }) => {
    test.setTimeout(240000);
    const manager = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const managerId = (await query("select id from auth.users where email = $1", [manager])).rows[0].id as string;
    const original = process.env.E2E_OWNER_PASSWORD!;
    const admin = localAuthAdmin();
    const main = page.getByRole("main");
    try {
      await login(page, manager);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT') on conflict (user_id) do update set role = 'SUPPORT_AGENT'", [managerId]);

      // Outra sessão do mesmo usuário: é encerrada na troca.
      const otherContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
      const other = await otherContext.newPage();
      await submitLogin(other, manager, original);
      await expect(other).not.toHaveURL(/\/login/);

      await page.goto("/master/seguranca");
      const panel = main.getByTestId("change-password");
      await hydrated(panel.getByRole("button", { name: "Usar a senha atual" }));
      await panel.getByLabel("Senha atual", { exact: true }).fill("senha-atual-errada-1");
      await panel.getByLabel("Nova senha", { exact: true }).fill(NEW_PASSWORD);
      await panel.getByLabel("Confirme a nova senha", { exact: true }).fill(NEW_PASSWORD);
      await panel.getByRole("button", { name: "Alterar senha", exact: true }).click();
      await expect(panel.getByRole("alert").first()).toContainText(/senha atual incorreta/i);
      expect((await admin.auth.signInWithPassword({ email: manager, password: NEW_PASSWORD })).error).not.toBeNull();

      await panel.getByLabel("Senha atual", { exact: true }).fill(original);
      await panel.getByLabel("Nova senha", { exact: true }).fill(NEW_PASSWORD);
      await panel.getByLabel("Confirme a nova senha", { exact: true }).fill(NEW_PASSWORD);
      await panel.getByRole("button", { name: "Alterar senha", exact: true }).click();
      await expect(main.getByTestId("change-password-done")).toBeVisible();
      expect((await admin.auth.signInWithPassword({ email: manager, password: NEW_PASSWORD })).error).toBeNull();
      await admin.auth.signOut({ scope: "local" });

      // A outra sessão caiu; esta continua aberta.
      await other.goto("/master");
      await expect(other).toHaveURL(/\/login/);
      await otherContext.close();
      await page.goto("/master/seguranca");
      await expect(page).toHaveURL(/\/master\/seguranca/);

      // Agora com o código enviado ao e-mail da própria conta.
      const before = await knownMailIds(manager);
      await allowNewSend(managerId);
      const codePanel = main.getByTestId("change-password");
      await codePanel.getByTestId("change-password-method-code").click();
      await hydrated(codePanel.getByTestId("change-password-send-code"));
      await codePanel.getByTestId("change-password-send-code").click();
      await expect(codePanel.getByTestId("change-password-code-status")).toContainText(/enviamos um código/i);
      const mail = await localAuthEmail(manager, before);
      await codePanel.getByLabel("Código de 6 dígitos", { exact: true }).fill("000000");
      await codePanel.getByLabel("Nova senha", { exact: true }).fill(original);
      await codePanel.getByLabel("Confirme a nova senha", { exact: true }).fill(original);
      await codePanel.getByRole("button", { name: "Alterar senha", exact: true }).click();
      await expect(codePanel.getByRole("alert").last()).toContainText(/incorreto ou vencido/i);
      await expect(codePanel.getByLabel("Código de 6 dígitos", { exact: true })).toHaveValue("");
      await codePanel.getByLabel("Código de 6 dígitos", { exact: true }).fill(mail.code!);
      await codePanel.getByLabel("Nova senha", { exact: true }).fill(original);
      await codePanel.getByLabel("Confirme a nova senha", { exact: true }).fill(original);
      await codePanel.getByRole("button", { name: "Alterar senha", exact: true }).click();
      await expect(main.getByTestId("change-password-done")).toBeVisible();
      expect((await admin.auth.signInWithPassword({ email: manager, password: original })).error).toBeNull();
    } finally {
      await admin.auth.admin.updateUserById(managerId, { password: original });
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
  });

  test("MASTER envia o código de redefinição ao proprietário; o suporte não vê o botão", async ({ page }) => {
    test.setTimeout(180000);
    const { email, tenantId } = await owner();
    const manager = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const managerId = (await query("select id from auth.users where email = $1", [manager])).rows[0].id as string;
    try {
      await login(page, manager);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT') on conflict (user_id) do update set role = 'SUPPORT_AGENT'", [managerId]);
      await page.goto(`/master/lojas/${tenantId}`);
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(main.getByTestId("send-reset-code")).toHaveCount(0);

      await query("update public.platform_admins set role = 'MASTER' where user_id = $1", [managerId]);
      await page.goto(`/master/lojas/${tenantId}`);
      const button = main.getByTestId("send-reset-code").getByRole("button", { name: "Enviar código de redefinição" });
      await hydrated(button);
      await button.click();
      await page.getByRole("dialog").getByRole("button", { name: "Enviar código", exact: true }).click();
      await expect(main.getByTestId("confirm-dialog-success")).toContainText(/código enviado/i);
      const mail = await localAuthEmail(email);
      expect(mail.code).toMatch(/^\d{6}$/);

      // O código que o master disparou vale na tela pública (o master nunca o viu).
      await page.context().clearCookies();
      await page.goto("/recuperar-senha");
      await main.getByLabel("E-mail", { exact: true }).fill(email);
      await query("delete from public.rate_limit_counters where key like 'authrec:wait:%'");
      await main.getByRole("button", { name: "Enviar código", exact: true }).click();
      await expect(main.getByTestId("recovery-code-step")).toBeVisible();
    } finally {
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
  });
});
