import { randomBytes } from "node:crypto";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { localAuthEmail, syntheticDocument } from "./local-auth-mail";
import { query, watchErrors } from "./local-commerce";
import { LEGAL_VERSIONS } from "../../features/legal/versions";

/**
 * JON-222 visual 4 (item B) — cadastro do lojista em duas etapas.
 * Etapa 1: e-mail, senha (mostrar/ocultar) e termos. Etapa 2: nome, loja,
 * telefone e CPF/CNPJ. Termos, anti-robô e teste grátis por documento
 * conferidos no servidor; erro mantém o que foi digitado; quem para no meio
 * retoma (mesmo navegador, ou confirmando o e-mail em outro).
 * Roda com confirmação de e-mail ligada, como em produção (o Supabase
 * local de CI exige). Contas e documentos sintéticos, só no Supabase local.
 */

async function contrastOf(locator: Locator) {
  return locator.evaluate((el) => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (css: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    const layers: [number, number, number, number][] = [];
    for (let node: Element | null = el; node; node = node.parentElement) {
      const c = rgba(getComputedStyle(node).backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 1) break;
    }
    let bg: [number, number, number] = [0, 0, 0];
    for (const [r, g, b, a] of layers.reverse()) bg = [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
    const [fr, fg, fb, fa] = rgba(getComputedStyle(el).color);
    const fgc = [fr * fa + bg[0] * (1 - fa), fg * fa + bg[1] * (1 - fa), fb * fa + bg[2] * (1 - fa)];
    const lum = (c: number[]) => {
      const l = c.map((x) => {
        const v = x / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
    };
    const [hi, lo] = [lum(fgc), lum(bg)].sort((a, b) => b - a);
    return (hi! + 0.05) / (lo! + 0.05);
  });
}

async function smallTargets(page: Page) {
  return page.locator("main form, main > div").first().evaluate((root) =>
    [...root.querySelectorAll("a, button, input:not([type=hidden])")]
      .filter((n) => (n as HTMLElement).checkVisibility?.() !== false && n.getBoundingClientRect().width > 0)
      .map((n) => (n instanceof HTMLInputElement && n.type === "checkbox" ? n.closest("label")! : n))
      .filter((n) => n.getBoundingClientRect().height < 44)
      .map((n) => `${n.tagName} "${(n.textContent || n.getAttribute("aria-label") || "").trim().slice(0, 30)}" ${Math.round(n.getBoundingClientRect().height)}px`),
  );
}

test.describe("cadastro em duas etapas", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test.skip(process.env.E2E_EMAIL_CONFIRMATION !== "1", "Precisa da confirmação de e-mail ligada (como em produção).");
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "uma vez, com larguras no próprio teste"));

  test("conta, depois loja: erros mantêm o digitado, retomada ao confirmar em outro navegador e teste grátis por documento", async ({ page, browser }) => {
    test.setTimeout(180000);
    const errors = watchErrors(page);
    const nonce = randomBytes(5).toString("hex");
    const email = `duas-etapas-${nonce}@example.test`;
    const password = `Duas-etapas-${nonce}-A9!`;
    const cpf = syntheticDocument(randomBytes(9));

    // Etapa 1 a 360 px: só conta; mostrar/ocultar; alvos de 44 px; contraste AA.
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/cadastro");
    await expect(page.getByRole("heading", { level: 1, name: "Crie sua conta" })).toBeVisible();
    await expect(page.getByTestId("signup-steps").locator('[aria-current="step"]')).toContainText("Etapa 1 de 2: Conta");
    await expect(page.getByLabel("Nome da loja", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("CPF / CNPJ", { exact: true })).toHaveCount(0);
    const passwordInput = page.getByLabel("Senha", { exact: true });
    await passwordInput.fill("curta1");
    await expect(passwordInput).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Mostrar senha" }).click();
    await expect(passwordInput).toHaveAttribute("type", "text");
    await expect(page.getByRole("button", { name: "Ocultar senha" })).toHaveAttribute("aria-pressed", "true");
    expect(await smallTargets(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    for (const text of [page.getByText("Use pelo menos 8 caracteres."), page.getByTestId("signup-steps").getByText("Loja"), page.getByText("Li e aceito os")]) {
      expect(await contrastOf(text)).toBeGreaterThanOrEqual(4.5);
    }

    // Sem aceite: o navegador avisa e nada é criado.
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByRole("button", { name: "Continuar", exact: true }).click();
    await expect(page.locator("#acceptTerms-error")).toHaveText("É necessário aceitar os termos para continuar.");
    // Senha curta: o servidor recusa e o formulário guarda e-mail, senha e aceite.
    await page.locator('input[name="acceptTerms"]').check();
    await page.getByRole("button", { name: "Continuar", exact: true }).click();
    await expect(page.locator("#password-error")).toHaveText("A senha precisa ter pelo menos 8 caracteres");
    await expect(page.getByLabel("E-mail", { exact: true })).toHaveValue(email);
    await expect(passwordInput).toHaveValue("curta1");
    await expect(page.locator('input[name="acceptTerms"]')).toBeChecked();
    expect((await query("select count(*)::int n from auth.users where email = $1", [email])).rows[0].n).toBe(0);

    await passwordInput.fill(password);
    await page.getByRole("button", { name: "Continuar", exact: true }).click();

    // Etapa 2 (sem sessão: o e-mail ainda vai ser confirmado), sem pedir o aceite de novo.
    await expect(page.getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();
    await expect(page.getByTestId("signup-steps").locator('[aria-current="step"]')).toContainText("Etapa 2 de 2: Loja");
    await expect(page.getByTestId("signup-steps")).toContainText("(concluída)");
    await expect(page.locator('input[name="acceptTerms"]')).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Usar outro e-mail" })).toHaveAttribute("href", "/cadastro?nova=1");
    expect(await smallTargets(page)).toEqual([]);
    expect((await query("select count(*)::int n from auth.users where email = $1", [email])).rows[0].n).toBe(1);

    // Parou no meio: sair e voltar no mesmo navegador reabre a etapa 2.
    await page.goto("/");
    await page.goto("/cadastro");
    await expect(page.getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();

    // Documento inválido: erro no campo e o resto continua preenchido.
    await page.getByLabel("Nome completo", { exact: true }).fill("Lojista Duas Etapas");
    await page.getByLabel("Nome da loja", { exact: true }).fill(`Loja Duas Etapas ${nonce}`);
    await page.getByLabel("Telefone", { exact: true }).fill("11988887777");
    await page.getByLabel("CPF / CNPJ", { exact: true }).fill("11111111111");
    await page.getByRole("button", { name: "Começar teste grátis", exact: true }).click();
    await expect(page.locator("#document-error")).toHaveText("CPF/CNPJ inválido");
    await expect(page.getByLabel("Nome da loja", { exact: true })).toHaveValue(`Loja Duas Etapas ${nonce}`);
    await expect(page.getByLabel("Nome completo", { exact: true })).toHaveValue("Lojista Duas Etapas");
    await expect(page.getByLabel("Telefone", { exact: true })).toHaveValue("11988887777");
    expect(errors).toEqual([]);

    // Para aqui e confirma o e-mail em OUTRO navegador (ex.: cadastro no app
    // do Instagram, e-mail aberto no Safari). O link usa token_hash
    // (supabase/templates/confirmation.html), então confirma e abre a sessão
    // ali mesmo, sem depender do navegador do cadastro; a etapa 2 pede o
    // aceite, porque a prova da etapa 1 ficou no outro navegador.
    const mail = await localAuthEmail(email);
    expect(mail.link).toContain("/auth/confirm?token_hash=");
    const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const resumed = await other.newPage();
      await resumed.goto(mail.link);
      await expect(resumed).toHaveURL(/\/cadastro\?confirmed=1$/);
      expect((await query("select email_confirmed_at is not null ok from auth.users where email = $1", [email])).rows[0].ok).toBe(true);
      await expect(resumed.getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();
      await expect(resumed.getByText("Seu e-mail está confirmado.", { exact: false })).toBeVisible();
      await resumed.getByLabel("Nome completo", { exact: true }).fill("Lojista Duas Etapas");
      await resumed.getByLabel("Nome da loja", { exact: true }).fill(`Loja Duas Etapas ${nonce}`);
      await resumed.getByLabel("Telefone", { exact: true }).fill("11988887777");
      await resumed.getByLabel("CPF / CNPJ", { exact: true }).fill(cpf);
      await resumed.getByRole("button", { name: "Começar teste grátis", exact: true }).click();
      await expect(resumed.locator("#acceptTerms-error")).toHaveText("É necessário aceitar os termos para continuar.");
      await resumed.locator('input[name="acceptTerms"]').check();
      await resumed.getByRole("button", { name: "Começar teste grátis", exact: true }).click();
      await expect(resumed).toHaveURL(/\/trial\/sucesso\?tenant=/);
    } finally {
      await other.close();
    }
    const signup = (
      await query(
        `select (select count(*)::int from public.tenants t where t.created_by = u.id) tenants,
                (select count(*)::int from public.trial_records tr join public.tenants t on t.id = tr.tenant_id where t.created_by = u.id) trials
           from auth.users u where u.email = $1`,
        [email],
      )
    ).rows[0];
    expect(signup).toEqual({ tenants: 1, trials: 1 });
    // O aceite ficou registrado (marcado no formulário da etapa 2, porque a
    // prova da etapa 1 ficou no outro navegador): Termos e Política, com a
    // versão vigente quando a pessoa marcou.
    const acceptances = (
      await query(
        `select a.document, a.source, a.version
           from public.terms_acceptances a join auth.users u on u.id = a.user_id where u.email = $1 order by a.document`,
        [email],
      )
    ).rows;
    expect(acceptances).toEqual([
      { document: "privacy", source: "store_details_form", version: LEGAL_VERSIONS.privacy },
      { document: "terms", source: "store_details_form", version: LEGAL_VERSIONS.terms },
    ]);

    // Mesmo documento em outra conta: o banco nega o segundo teste grátis.
    const second = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const again = await second.newPage();
      const email2 = `duas-etapas-2-${nonce}@example.test`;
      await again.goto("/cadastro");
      await again.getByLabel("E-mail", { exact: true }).fill(email2);
      await again.getByLabel("Senha", { exact: true }).fill(password);
      await again.locator('input[name="acceptTerms"]').check();
      await again.getByRole("button", { name: "Continuar", exact: true }).click();
      await expect(again.getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();
      await again.getByLabel("Nome completo", { exact: true }).fill("Outra Conta");
      await again.getByLabel("Nome da loja", { exact: true }).fill(`Segunda Loja ${nonce}`);
      await again.getByLabel("Telefone", { exact: true }).fill("11977776666");
      await again.getByLabel("CPF / CNPJ", { exact: true }).fill(cpf);
      await again.getByRole("button", { name: "Começar teste grátis", exact: true }).click();
      await expect(again).toHaveURL(/\/confirmar-email$/);
      // Confirmar no mesmo navegador conclui sozinho; o banco nega o segundo teste grátis.
      await again.goto((await localAuthEmail(email2)).link);
      await expect(again).toHaveURL(/\/trial\/ja-utilizado/);
    } finally {
      await second.close();
    }
  });
});
