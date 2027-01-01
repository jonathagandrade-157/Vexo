import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { localAuthAdmin, localAuthEmail, syntheticDocument } from "./local-auth-mail";

async function query(sql: string, values: unknown[], actorId?: string) {
  if (process.env.E2E_ISOLATED_SUPABASE !== "1" || !["127.0.0.1", "localhost"].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error("Auth mutations require a disposable loopback database.");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    if (actorId) {
      await client.query("begin");
      await client.query("set local role authenticated");
      await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: actorId, role: "authenticated" })]);
    }
    const result = await client.query(sql, values);
    if (actorId) await client.query("commit");
    return result;
  } finally { await client.end(); }
}
test.describe("e-mails Auth locais", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1" || process.env.E2E_EMAIL_CONFIRMATION !== "1", "Requires isolated Auth and local Mailpit.");
  test("recupera senha por e-mail e rejeita link utilizado ou expirado", async ({ page }) => {
    const email = `recovery-${randomBytes(6).toString("hex")}@example.test`;
    const admin = localAuthAdmin();
    const password = "Synthetic-before-A9!"; const newPassword = "Synthetic-after-B8!";
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    expect(created.error).toBeNull();
    await page.goto("/recuperar-senha");
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByRole("button", { name: "Enviar código", exact: true }).click();
    // K0: o pedido leva à tela do código; o link do mesmo e-mail continua valendo como alternativa.
    await expect(page.getByRole("main").getByTestId("recovery-code-step")).toBeVisible();
    const message = await localAuthEmail(email);
    // Contrato da volta: o link do e-mail de recuperação é o padrão do Auth (ConfirmationURL), o único que o código
    // anterior (1630a29) entende; o modelo não pode voltar a apontar só para /auth/confirm?token_hash.
    expect(new URL(message.link).pathname).toBe("/auth/v1/verify");
    expect(message.code).toMatch(/^\d{6}$/);
    await page.goto(message.link);
    await expect(page).toHaveURL(/\/redefinir-senha$/);
    await page.getByLabel("Nova senha", { exact: true }).fill(newPassword);
    await page.getByLabel("Confirme a nova senha", { exact: true }).fill(newPassword);
    await page.getByRole("button", { name: "Salvar nova senha", exact: true }).click();
    await expect(page.getByText("Senha atualizada com sucesso. Entre novamente com sua nova senha.")).toBeVisible();
    const check = localAuthAdmin();
    expect((await check.auth.signInWithPassword({ email, password })).error).not.toBeNull();
    expect((await check.auth.signInWithPassword({ email, password: newPassword })).error).toBeNull();
    await check.auth.signOut();
    await page.goto(message.link);
    await expect(page.getByText("Este link de redefinição é inválido ou já expirou.")).toBeVisible();
    const expired = await admin.auth.admin.generateLink({ type: "recovery", email });
    expect(expired.error).toBeNull();
    await query("update auth.users set recovery_sent_at=now()-interval '2 hours' where id=$1", [created.data.user!.id]);
    await page.goto(`/auth/confirm?type=recovery&token_hash=${expired.data.properties!.hashed_token}`);
    await expect(page.getByText("Este link de redefinição é inválido ou já expirou.")).toBeVisible();
    await expect(page.getByLabel("Nova senha", { exact: true })).toHaveCount(0);
  });

  test("retoma em outro navegador e após perder cookies sem duplicar loja nem confiar em metadados editáveis", async ({ page }) => {
    const nonce = randomBytes(6).toString("hex"); const email = `resume-${nonce}@example.test`;
    const forgedHash = "0".repeat(64);
    const generated = await localAuthAdmin().auth.admin.generateLink({ type: "signup", email, password: "Synthetic-resume-A9!", options: { data: { document_hash: forgedHash, cpf_hash: forgedHash } } });
    expect(generated.error).toBeNull();
    await page.goto(`/auth/confirm?type=signup&token_hash=${generated.data.properties!.hashed_token}`);
    await expect(page.getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();
    await expect(page.getByLabel("Senha", { exact: true })).toHaveCount(0);
    // Reproduce a committed create_tenant followed by a failed trial. Then
    // lose every browser cookie before a new login; only the DB can resume.
    const interrupted = await query("select (public.create_tenant($1, $2)).id as id", [`Retomada ${nonce}`, `retomada-${nonce}`], generated.data.user!.id);
    const originalTenantId = interrupted.rows[0].id;
    await page.context().clearCookies();
    await page.goto("/login");
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Senha", { exact: true }).fill("Synthetic-resume-A9!");
    await page.getByRole("button", { name: "Entrar na Only Seller", exact: true }).click();
    await expect(page).toHaveURL(/\/cadastro$/);
    await page.getByLabel("Nome da loja", { exact: true }).fill(`Retomada ${nonce}`);
    await page.getByLabel("Nome completo", { exact: true }).fill("Conta sintética retomada");
    await page.getByLabel("Telefone", { exact: true }).fill("11999999999");
    await page.getByLabel("CPF / CNPJ", { exact: true }).fill(syntheticDocument(randomBytes(9)));
    await page.locator('input[name="acceptTerms"]').check();
    await page.getByRole("button", { name: "Começar teste grátis", exact: true }).click();
    await expect(page).toHaveURL(/\/trial\/sucesso\?tenant=/);
    expect(new URL(page.url()).searchParams.get("tenant")).toBe(originalTenantId);
    const count = await query("select count(*)::int as total from public.tenants t join auth.users u on t.created_by=u.id where u.email=$1", [email]);
    expect(count.rows[0].total).toBe(1);
    const profile = await query("select cpf_hash from public.profiles p join auth.users u on p.id=u.id where u.email=$1", [email]);
    expect(profile.rows[0].cpf_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(profile.rows[0].cpf_hash).not.toBe(forgedHash);
    await page.goto("/cadastro");
    await expect(page).toHaveURL(/\/onboarding\/segmento$/);
  });
  // JON-222 visual 4: cadastro no app do Instagram, e-mail aberto no Safari. O link por token_hash
  // (supabase/templates/confirmation.html) não depende do navegador de origem; o link antigo, com code
  // (PKCE), segue valendo no navegador onde a conta foi criada.
  test("confirmação por token_hash vale em outro navegador; link antigo com code vale no de origem", async ({ page, browser }) => {
    const signUp = async (target: typeof page, email: string) => {
      await target.goto("/cadastro");
      await target.getByLabel("E-mail", { exact: true }).fill(email);
      await target.getByLabel("Senha", { exact: true }).fill(`Synthetic-cross-${randomBytes(4).toString("hex")}-A9!`);
      await target.locator('input[name="acceptTerms"]').check();
      await target.getByRole("button", { name: "Continuar", exact: true }).click();
      await expect(target.getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();
      await expect(target.getByText("Se este e-mail já tiver conta, nenhum link chega: entre com sua senha.")).toBeVisible();
    };

    const crossEmail = `cross-${randomBytes(6).toString("hex")}@example.test`;
    await signUp(page, crossEmail);
    const mail = await localAuthEmail(crossEmail);
    expect(new URL(mail.link).pathname).toBe("/auth/confirm");
    expect(new URL(mail.link).searchParams.get("type")).toBe("email");
    const other = await browser.newContext();
    try {
      const otherPage = await other.newPage();
      await otherPage.goto(mail.link);
      // Etapa 2 já com sessão: e-mail confirmado, sem pedir senha; sem a prova da etapa 1 deste navegador, pede o aceite.
      await expect(otherPage).toHaveURL(/\/cadastro/);
      await expect(otherPage.getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();
      await expect(otherPage.getByText("Seu e-mail está confirmado. Falta só contar sobre a loja.")).toBeVisible();
      await expect(otherPage.getByLabel("Senha", { exact: true })).toHaveCount(0);
      await expect(otherPage.locator('input[name="acceptTerms"]')).toHaveCount(1);
      // O mesmo link não vale de novo: a mensagem leva primeiro a entrar.
      await otherPage.context().clearCookies();
      await otherPage.goto(mail.link);
      await expect(otherPage).toHaveURL(/\/confirmar-email\?error=invalid_link/);
      await expect(otherPage.locator("main").getByRole("alert")).toContainText("Não deu para confirmar com este link.");
      await expect(otherPage.getByTestId("confirmation-sign-in")).toHaveAttribute("href", "/login");
    } finally {
      await other.close();
    }
    const confirmed = await query("select email_confirmed_at is not null as ok from auth.users where email = $1", [crossEmail]);
    expect(confirmed.rows[0].ok).toBe(true);

    // Link antigo (modelo padrão do Supabase): /auth/v1/verify com o mesmo token, volta ao app com ?code=.
    const legacyContext = await browser.newContext();
    try {
      const legacyPage = await legacyContext.newPage();
      const legacyEmail = `legacy-${randomBytes(6).toString("hex")}@example.test`;
      await signUp(legacyPage, legacyEmail);
      const legacyMail = await localAuthEmail(legacyEmail);
      const verify = new URL("/auth/v1/verify", process.env.NEXT_PUBLIC_SUPABASE_URL);
      verify.searchParams.set("token", legacyMail.tokenHash);
      verify.searchParams.set("type", "signup");
      verify.searchParams.set("redirect_to", "http://127.0.0.1:3100/auth/confirm?purpose=signup");
      const codeSeen = legacyPage.waitForRequest((request) => request.url().startsWith("http://127.0.0.1:3100/auth/confirm") && new URL(request.url()).searchParams.has("code"));
      await legacyPage.goto(verify.toString());
      await codeSeen;
      await expect(legacyPage.getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();
      await expect(legacyPage.getByText("Seu e-mail está confirmado. Falta só contar sobre a loja.")).toBeVisible();
    } finally {
      await legacyContext.close();
    }
  });
});
