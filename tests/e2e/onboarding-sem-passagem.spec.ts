import { randomBytes } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { localAuthEmail, syntheticDocument } from "./local-auth-mail";
import { login, query, tenantId as ownerTenantId, visual, watchErrors } from "./local-commerce";

/**
 * JON-275 — onboarding sem telas de passagem. Depois de confirmar o e-mail e dar os dados da loja, "Configurar minha loja"
 * leva direto à tela única "Publicar sua loja" (prévia + botão) e, ao publicar, ao cadastro do primeiro produto. "Seu negócio"
 * e "Revisar loja" saíram do caminho. Garantias que continuam: progresso gravado, tenant só da sessão, quem já passou do
 * onboarding não volta, links antigos caem na etapa certa (nunca 404), e quem retoma pela metade (inclusive com linhas
 * antigas de progresso) chega na tela certa. Supabase local descartável, dados sintéticos.
 */
test.describe("onboarding sem telas de passagem (JON-275)", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test.skip(process.env.E2E_EMAIL_CONFIRMATION !== "1", "Precisa da confirmação de e-mail ligada (como em produção).");

  /** Conta nova até a tela de sucesso do teste grátis (mesmo caminho real do cronômetro). */
  async function signUp(page: Page, label: string) {
    const nonce = randomBytes(5).toString("hex");
    const email = `onb275-${label}-${nonce}@example.test`;
    const password = `Onb-275-${nonce}-A9!`;
    await page.goto("/cadastro");
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Senha", { exact: true }).fill(password);
    await page.locator('input[name="acceptTerms"]').check();
    await page.getByRole("main").getByRole("button", { name: "Continuar", exact: true }).click();
    await expect(page.getByRole("main").getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();
    await page.goto((await localAuthEmail(email)).link);
    await page.getByLabel("Nome completo", { exact: true }).fill("Lojista Onb");
    await page.getByLabel("Nome da loja", { exact: true }).fill(`Loja Onb ${nonce}`);
    await page.getByLabel("Telefone", { exact: true }).fill("11988887777");
    await page.getByLabel("CPF / CNPJ", { exact: true }).fill(syntheticDocument(randomBytes(9)));
    await page.getByRole("main").getByRole("button", { name: "Começar teste grátis", exact: true }).click();
    await expect(page).toHaveURL(/\/trial\/sucesso\?tenant=/);
    const tenant = new URL(page.url()).searchParams.get("tenant")!;
    return { email, password, tenant };
  }

  async function signIn(page: Page, email: string, password: string) {
    await page.context().clearCookies();
    await page.goto("/login");
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Senha", { exact: true }).fill(password);
    await page.getByRole("main").getByRole("button", { name: "Entrar na Only Seller", exact: true }).click();
    // Espera o login terminar (a sessão só existe depois do redirecionamento) antes de qualquer outra navegação.
    await expect(page).not.toHaveURL(/\/login/);
  }

  const progress = async (tenant: string) =>
    (await query("select step_key, status from public.onboarding_progress where tenant_id = $1 order by step_key", [tenant])).rows as { step_key: string; status: string }[];

  test("caminho novo: configurar → publicar (prévia + botão) → cadastro do primeiro produto; progresso gravado e links antigos redirecionam", async ({ page }, info) => {
    test.setTimeout(240_000);
    const errors = watchErrors(page);
    const main = page.getByRole("main");
    const { tenant } = await signUp(page, "novo");
    await main.getByRole("button", { name: /Configurar minha loja/ }).click();
    await expect(page).toHaveURL(/\/onboarding\/publicar$/);
    await expect(main.getByRole("heading", { level: 1, name: "Publicar sua loja" })).toBeVisible();
    // Não há campo nem "Pular por enquanto"/"Continuar": só a prévia e o botão que publica.
    await expect(main.locator("input:not([type=hidden]), select, textarea")).toHaveCount(0);
    await expect(main.getByRole("button", { name: /Pular|Continuar/ })).toHaveCount(0);
    // Nada de "Voltar" para uma etapa já resolvida (levaria de volta para esta mesma tela).
    await expect(main.getByRole("link", { name: /Voltar/ })).toHaveCount(0);
    await expect(main.getByRole("button", { name: "Publicar minha loja", exact: true })).toBeVisible();
    await expect(main.getByText("Sua loja ainda não tem produtos", { exact: false })).toBeVisible();
    expect(await progress(tenant)).toEqual([{ step_key: "segmento", status: "completed" }]);
    expect((await query("select onboarding_completed_at from public.tenants where id = $1", [tenant])).rows[0].onboarding_completed_at).toBeNull();
    await visual(page, info, "publicar-tela-unica");

    // A 360×800 o botão aparece sem rolar, acima da prévia.
    await page.setViewportSize({ width: 360, height: 800 });
    const button = main.getByRole("button", { name: "Publicar minha loja", exact: true });
    const box = (await button.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(800);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await visual(page, info, "publicar-tela-unica-360");

    // Links antigos e chaves inventadas: etapa pendente real, nunca 404.
    for (const old of ["/onboarding/seu-negocio", "/onboarding/revisar", "/onboarding/segmento", "/onboarding/produtos", "/onboarding"]) {
      const response = await page.goto(old);
      expect(response?.status(), old).toBeLessThan(400);
      await expect(page, old).toHaveURL(/\/onboarding\/publicar$/);
    }

    await main.getByRole("button", { name: "Publicar minha loja", exact: true }).dblclick();
    await expect(page).toHaveURL(/\/painel\/produtos\/novo$/);
    expect((await query("select onboarding_completed_at is not null done from public.tenants where id = $1", [tenant])).rows[0].done).toBe(true);
    expect(await progress(tenant)).toEqual([
      { step_key: "publicar", status: "completed" },
      { step_key: "segmento", status: "completed" },
    ]);
    // Quem já passou do onboarding não volta para ele.
    for (const done of ["/onboarding", "/onboarding/publicar", "/onboarding/segmento", "/onboarding/revisar"]) {
      await page.goto(done);
      await expect(page, done).toHaveURL(/\/painel$/);
    }
    expect(errors.filter((message) => !/_next\/image|status of 400/.test(message))).toEqual([]);
  });

  test("retomar pela metade, com linhas antigas de 'seu-negocio'/'revisar': cai em publicar; loja que já tem produto vai ao painel", async ({ page }) => {
    test.setTimeout(240_000);
    const main = page.getByRole("main");
    const { email, password, tenant } = await signUp(page, "retoma");
    await main.getByRole("button", { name: /Configurar minha loja/ }).click();
    await expect(page).toHaveURL(/\/onboarding\/publicar$/);

    // Estado de quem parou no meio ANTES da mudança: etapas antigas resolvidas, publicação pendente.
    await query("insert into public.onboarding_progress(tenant_id, step_key, status, completed_at) values($1,'seu-negocio','skipped',now()),($1,'revisar','completed',now())", [tenant]);
    await query("insert into public.products(tenant_id,name,slug,price,status) values($1,'Produto já cadastrado','ja-cadastrado',10,'inactive')", [tenant]);

    await signIn(page, email, password);
    for (const entry of ["/onboarding", "/onboarding/seu-negocio", "/onboarding/revisar", "/onboarding/segmento"]) {
      await page.goto(entry);
      await expect(page, entry).toHaveURL(/\/onboarding\/publicar$/);
    }
    expect((await query("select onboarding_completed_at from public.tenants where id = $1", [tenant])).rows[0].onboarding_completed_at).toBeNull();

    // Já tem produto (mesmo inativo): publicar leva ao painel, não ao cadastro do primeiro produto.
    await main.getByRole("button", { name: "Publicar minha loja", exact: true }).click();
    await expect(page).toHaveURL(/\/painel$/);
    expect((await query("select onboarding_completed_at is not null done from public.tenants where id = $1", [tenant])).rows[0].done).toBe(true);
  });

  test("tenant vem só da sessão: quem não é dono com onboarding pendente não publica nem vê a tela; repetir a ação do servidor não conclui nada", async ({ page }) => {
    test.setTimeout(240_000);
    const main = page.getByRole("main");
    const emails = JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>;
    const { email, password, tenant } = await signUp(page, "sessao");
    await main.getByRole("button", { name: /Configurar minha loja/ }).click();
    await expect(page).toHaveURL(/\/onboarding\/publicar$/);
    // Captura a chamada real da ação "publicar" do dono, mas sem deixá-la terminar: a repete depois como outra pessoa.
    let request: import("@playwright/test").Request | null = null;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.headers()["next-action"] && !request) request = r;
    });
    await main.getByRole("button", { name: "Publicar minha loja", exact: true }).click();
    await expect(page).toHaveURL(/\/painel\/produtos\/novo$/);
    expect(request).not.toBeNull();
    const captured = request as unknown as import("@playwright/test").Request;
    const headers = captured.headers();
    const body = captured.postDataBuffer()!.toString("utf8");
    expect(body).toContain("publicar");
    // Desfaz a publicação para provar que a repetição, feita por outra conta, não a refaz.
    await query("update public.tenants set onboarding_completed_at = null where id = $1", [tenant]);

    await page.context().clearCookies();
    await login(page, emails.OPERATOR);
    const replay = await page.context().request.post(captured.url(), {
      headers: { "next-action": headers["next-action"]!, "content-type": headers["content-type"]!, origin: "http://127.0.0.1:3100" },
      data: Buffer.from(body),
      maxRedirects: 0,
    });
    expect(replay.status()).toBeLessThan(500);
    expect(await replay.text()).toContain("Nenhuma loja pendente");
    expect((await query("select onboarding_completed_at from public.tenants where id = $1", [tenant])).rows[0].onboarding_completed_at).toBeNull();
    for (const url of ["/onboarding/publicar", "/onboarding"]) {
      await page.goto(url);
      await expect(page, url).not.toHaveURL(/\/onboarding/);
    }
    // A loja do e2e (já concluída) também não é jogada de volta para o onboarding.
    await page.context().clearCookies();
    await login(page);
    await page.goto("/onboarding/publicar");
    await expect(page).toHaveURL(/\/painel$/);
    expect(await ownerTenantId()).toBeTruthy();
    void email;
    void password;
  });
  test("estados da tela de publicar: sem violação de acessibilidade (claro e escuro) e falha de rede mostra aviso, reabilita o botão e publica na nova tentativa", async ({ page }) => {
    test.setTimeout(240_000);
    const main = page.getByRole("main");
    const { tenant } = await signUp(page, "estados");
    await main.getByRole("button", { name: /Configurar minha loja/ }).click();
    await expect(page).toHaveURL(/\/onboarding\/publicar$/);
    await expect(main.getByRole("button", { name: "Publicar minha loja", exact: true })).toBeVisible();

    // axe A e AA nos dois temas (a prévia da loja, um iframe da própria loja, tem a varredura dela em outro teste).
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      // O tema segue a media query por um ouvinte (ThemeProvider) e as cores têm transição curta: mede o contraste só depois que o
      // atributo do tema virou e nenhuma animação está rodando, senão o axe pode ler a cor do meio da troca.
      await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, scheme);
      await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"));
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).exclude("iframe").analyze();
      expect(
        results.violations.map((v) => `${scheme}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`),
      ).toEqual([]);
    }

    // Falha de rede na hora de publicar: aviso à vista, nada gravado, botão de volta; a nova tentativa publica.
    await page.route("**/onboarding/publicar", (route) => (route.request().method() === "POST" ? route.abort("failed") : route.continue()));
    await main.getByRole("button", { name: "Publicar minha loja", exact: true }).click();
    await expect(main.getByRole("alert")).toContainText("Sem resposta do servidor");
    await expect(page).toHaveURL(/\/onboarding\/publicar$/);
    await expect(main.getByRole("button", { name: "Publicar minha loja", exact: true })).not.toHaveAttribute("aria-disabled", "true");
    expect((await query("select onboarding_completed_at from public.tenants where id = $1", [tenant])).rows[0].onboarding_completed_at).toBeNull();
    await page.unroute("**/onboarding/publicar");
    await main.getByRole("button", { name: "Publicar minha loja", exact: true }).click();
    await expect(page).toHaveURL(/\/painel\/produtos\/novo$/);
    expect((await query("select onboarding_completed_at is not null done from public.tenants where id = $1", [tenant])).rows[0].done).toBe(true);
  });
});
