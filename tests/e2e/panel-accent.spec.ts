import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { ACCENT_PRESET_IDS, contrast, deriveAccentPalette, presetPalette, hexToTriplet, type AccentPresetId } from "../../features/theme/accent";
import { hydrated, login, query, tenantId, watchErrors } from "./local-commerce";

/**
 * JON-266 J-1 — neutros puros e paletas de destaque do painel do lojista e do master. Supabase local descartável,
 * dados sintéticos, 3 perfis. Prova: fundo branco/preto de verdade, trocar a paleta com prévia ao vivo e salvar,
 * primeiro quadro já na cor certa (servidor, sem JS), escolha isolada por pessoa e por área, "cores da minha loja" com
 * uma cor difícil (amarelo), o master não é afetado pela paleta do lojista (nem o contrário) e o logo continua vermelho.
 * Com J1_SHOTS=<pasta>, também grava capturas (só para a revisão visual; nada vai para o repositório).
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const roleEmail = (role: string) => (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>)[role]!;
const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;
const shell = (page: Page) => page.locator("[data-panel]");
const accentVar = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim());
const accentCookies = async (page: Page) => (await page.context().cookies()).filter((cookie) => cookie.name.startsWith("os_accent_"));

async function shot(page: Page, name: string) {
  const dir = process.env.J1_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-${name}.png`, fullPage: true });
}

/** Captura só de um trecho (sem cabeçalho fixo no meio): uma imagem por paleta e tema, para a revisão visual. */
async function shotOf(target: ReturnType<Page["locator"]>, name: string) {
  const dir = process.env.J1_SHOTS;
  if (dir) await target.screenshot({ path: `${dir}/${test.info().project.name}-${name}.png` });
}

/** Escolhe um cartão do seletor (o caminho que a pessoa usa): a prévia vale na hora, ainda sem salvar. */
async function pick(page: Page, choice: string) {
  const main = page.getByRole("main");
  const option = main.getByTestId(`accent-option-${choice}`);
  await hydrated(option.locator("input"));
  await option.click();
  await expect(option.locator("input")).toBeChecked();
}

async function save(page: Page, expected: string) {
  const main = page.getByRole("main");
  await main.getByTestId("accent-save").click();
  await expect(shell(page)).toHaveAttribute("data-accent", expected, { timeout: 15_000 });
  await expect(main.getByTestId("accent-save")).toBeDisabled();
}

async function axe(page: Page, label: string) {
  await page.waitForLoadState("networkidle");
  // A troca de cor anima (transição de cor, 160 ms): o axe só lê quando as cores chegaram ao valor final.
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(
    results.violations.map((v) => `${label}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`),
    label,
  ).toEqual([]);
}

test.describe("neutros puros", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`${scheme}: fundo e texto são branco e preto de verdade, sem matiz (painel, master e login)`, async ({ page }, info) => {
      test.setTimeout(180_000);
      await page.emulateMedia({ colorScheme: scheme });
      const expectedBg = scheme === "light" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)";
      const expectedFg = scheme === "light" ? "rgb(10, 10, 10)" : "rgb(250, 250, 250)";

      await page.goto("/login");
      await expect(page.locator("body")).toHaveCSS("background-color", expectedBg);
      await shot(page, `${scheme}-login`);

      await login(page);
      await expect(page.locator("body")).toHaveCSS("background-color", expectedBg);
      await expect(page.locator("body")).toHaveCSS("color", expectedFg);
      // Nenhuma superfície do painel tem matiz: R = G = B em todo contêiner do tema.
      const tinted = await page.evaluate(() => {
        const out: string[] = [];
        for (const name of ["--color-app", "--color-panel", "--color-raised", "--color-field", "--color-sidebar", "--color-line", "--color-fg", "--color-fg-muted", "--color-surface-container", "--color-surface-container-high", "--color-outline"]) {
          const [r, g, b] = getComputedStyle(document.documentElement).getPropertyValue(name).trim().split(" ").map(Number);
          if (r !== g || g !== b) out.push(`${name}=${r} ${g} ${b}`);
        }
        return out;
      });
      expect(tinted).toEqual([]);
      await shot(page, `${scheme}-painel`);

      // Master: mesma regra (o papel MASTER vale a partir da próxima página).
      const managerId = (await query("select id from auth.users where email = $1", [roleEmail("MANAGER")])).rows[0].id as string;
      await page.context().clearCookies();
      await login(page, roleEmail("MANAGER"));
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
      try {
        await page.goto("/master");
        await expect(page.getByRole("main")).toBeVisible();
        await expect(page.locator("body")).toHaveCSS("background-color", expectedBg);
        await shot(page, `${scheme}-master`);
        if (info.project.name === "chromium") await axe(page, `master ${scheme}`);
      } finally {
        await query("delete from public.platform_admins where user_id = $1", [managerId]);
      }
    });
  }
});

test.describe("paleta de destaque: painel do lojista", () => {
  test("padrão vermelho; escolher mostra a prévia sem salvar; salvar vale após recarregar e o cookie é desta pessoa", async ({ page }) => {
    test.setTimeout(180_000);
    const errors = watchErrors(page);
    await login(page);
    await page.goto("/painel/configuracoes/painel");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "Aparência do painel" })).toBeVisible();
    await expect(shell(page)).toHaveAttribute("data-accent", "red");
    await expect(main.getByTestId("accent-option-red")).toContainText("Padrão");
    expect(await accentVar(page)).toBe("223 46 34");
    await expect(main.getByTestId("accent-save")).toBeDisabled();
    for (const id of ACCENT_PRESET_IDS) await expect(main.getByTestId(`accent-option-${id}`)).toBeVisible();
    await expect(main.getByTestId("accent-option-store")).toBeVisible();
    await shot(page, "painel-aparencia-vermelho");

    // Prévia ao vivo: a tela inteira muda, nada foi gravado.
    await pick(page, "blue");
    await expect.poll(() => accentVar(page)).toBe(hexToTriplet("#2563EB"));
    await expect(main.getByTestId("accent-save")).toBeEnabled();
    expect(await accentCookies(page)).toEqual([]);
    await expect(shell(page)).toHaveAttribute("data-accent", "red");
    await shot(page, "painel-aparencia-azul-previa");

    // Descartar volta ao que estava salvo.
    await main.getByTestId("accent-discard").click();
    await expect.poll(() => accentVar(page)).toBe("223 46 34");
    await expect(main.getByTestId("accent-option-red").locator("input")).toBeChecked();

    // Salvar: o servidor redesenha com a paleta nova e ela sobrevive a recarregar.
    await pick(page, "blue");
    await save(page, "blue");
    await page.reload();
    await expect(shell(page)).toHaveAttribute("data-accent", "blue");
    expect(await accentVar(page)).toBe(hexToTriplet("#2563EB"));
    await expect(page.getByRole("main").getByTestId("accent-option-blue").locator("input")).toBeChecked();
    const cookies = await accentCookies(page);
    expect(cookies).toHaveLength(1);
    expect(cookies[0]!.name).toMatch(/^os_accent_p_[0-9a-f-]{36}$/);
    expect(cookies[0]!.value).toBe("blue");
    await shot(page, "painel-aparencia-azul-salvo");
    expect(errors).toEqual([]);

    // Voltar ao padrão.
    await pick(page, "red");
    await save(page, "red");
  });

  test("primeiro quadro já na cor certa: o HTML do servidor traz a paleta, sem depender de JavaScript (não pisca)", async ({ page, browser }) => {
    await login(page);
    await page.goto("/painel/configuracoes/painel");
    await pick(page, "green");
    await save(page, "green");
    const state = await page.context().storageState();
    const noJs = await browser.newContext({ javaScriptEnabled: false, storageState: state, baseURL: "http://127.0.0.1:3100" });
    try {
      const plain = await noJs.newPage();
      const response = await plain.goto("/painel");
      expect(response?.status()).toBe(200);
      await expect(plain.locator("[data-panel]")).toHaveAttribute("data-accent", "green");
      // Sem JS nada recolore depois: a variável já está no verde no primeiro quadro (sem `data-theme` vale o tema escuro).
      expect(await plain.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim())).toBe(hexToTriplet(presetPalette("green").dark.accent));
      const html = await (await noJs.request.get("/painel")).text();
      expect(html).toContain('data-accent="green"');
    } finally {
      await noJs.close();
    }
    await pick(page, "red");
    await save(page, "red");
  });

  test("sair da tela sem salvar descarta a prévia; cookie inválido ou adulterado cai no vermelho", async ({ page }) => {
    await login(page);
    await page.goto("/painel/configuracoes/painel");
    await pick(page, "orange");
    await expect.poll(() => accentVar(page)).toBe(hexToTriplet("#C2410C"));
    // Navegação dentro do app (o layout não redesenha): a prévia não pode ficar para trás.
    const home = isMobile(page)
      ? page.getByRole("navigation", { name: "Menu do celular" }).getByRole("link", { name: /Início/ })
      : page.getByRole("navigation", { name: "Menu do painel" }).getByRole("link", { name: /Início/ }).first();
    await home.click();
    await expect(page).toHaveURL(/\/painel$/);
    await expect.poll(() => accentVar(page)).toBe("223 46 34");

    const uid = (await query("select id from auth.users where email = $1", [process.env.E2E_OWNER_EMAIL!])).rows[0].id as string;
    for (const value of ["roxo", "RED", "red%3Bx", "__proto__"]) {
      await page.context().addCookies([{ name: `os_accent_p_${uid}`, value, url: "http://127.0.0.1:3100" }]);
      await page.goto("/painel");
      await expect(shell(page)).toHaveAttribute("data-accent", "red");
      expect(await accentVar(page)).toBe("223 46 34");
    }
  });

  test("a escolha é de cada pessoa: outro usuário no mesmo navegador continua no vermelho; apagar o cookie repõe pela cópia local", async ({ page }) => {
    await login(page);
    await page.goto("/painel/configuracoes/painel");
    await pick(page, "pink");
    await save(page, "pink");

    // "Limpar cookies" só da paleta: a cópia no localStorage repõe a escolha sem a pessoa fazer nada.
    await page.context().clearCookies({ name: /^os_accent_/ });
    await page.reload();
    await expect(shell(page)).toHaveAttribute("data-accent", "pink", { timeout: 15_000 });

    await page.context().clearCookies();
    await login(page, roleEmail("OPERATOR"));
    await expect(shell(page)).toHaveAttribute("data-accent", "red");
    expect(await accentVar(page)).toBe("223 46 34");

    // Limpeza: volta o dono ao padrão.
    await page.context().clearCookies();
    await login(page);
    await page.goto("/painel/configuracoes/painel");
    await pick(page, "red");
    await save(page, "red");
  });

  test("cores da minha loja com uma cor difícil (amarelo): a paleta é ajustada para passar no contraste, avisa e vale nos dois temas", async ({ page }) => {
    test.setTimeout(240_000);
    const tid = await tenantId();
    const before = (await query("select primary_color from public.tenants where id = $1", [tid])).rows[0].primary_color as string | null;
    const palette = deriveAccentPalette("#FFEB00");
    try {
      await query("update public.tenants set primary_color = '#FFEB00' where id = $1", [tid]);
      await login(page);
      await page.goto("/painel/configuracoes/painel");
      const main = page.getByRole("main");
      await pick(page, "store");
      await expect(main.getByTestId("accent-store-note")).toContainText("Ajustamos o tom");
      await save(page, "store");
      await expect(page.locator('[data-testid="accent-store-style"]')).toHaveCount(1);
      await shot(page, "painel-aparencia-loja-amarelo");

      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.reload();
        await expect(shell(page)).toHaveAttribute("data-accent", "store");
        const expected = palette[scheme];
        expect(await accentVar(page)).toBe(hexToTriplet(expected.accent));
        // O que a tela mostra passa no contraste: botão sobre o fundo (3:1) e texto sobre o botão (4,5:1).
        const bg = scheme === "light" ? "#FFFFFF" : "#000000";
        expect(contrast(expected.accent, bg)).toBeGreaterThanOrEqual(3);
        expect(contrast(expected.onAccent, expected.accent)).toBeGreaterThanOrEqual(4.5);
        await shot(page, `painel-aparencia-loja-amarelo-${scheme}`);
        await axe(page, `minha loja (amarelo) ${scheme}`);
      }

      // Sem cor principal na loja, "minha loja" não vale mais: o servidor cai no padrão em vez de quebrar.
      await query("update public.tenants set primary_color = null where id = $1", [tid]);
      await page.reload();
      await expect(shell(page)).toHaveAttribute("data-accent", "red");
      await expect(page.locator('[data-testid="accent-store-style"]')).toHaveCount(0);
      await expect(page.getByRole("main").getByTestId("accent-option-store").locator("input")).toBeDisabled();
    } finally {
      await query("update public.tenants set primary_color = $2 where id = $1", [tid, before]);
      await page.context().clearCookies({ name: /^os_accent_/ });
    }
  });

  test("axe AA nos dois temas, em cada paleta pronta (seletor, exemplo e item ativo do menu)", async ({ page }, info) => {
    test.setTimeout(420_000);
    test.skip(info.project.name === "mobile-360", "As mesmas telas já passam em chromium e mobile-chromium; o 360 só muda a largura.");
    await login(page);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/painel/configuracoes/painel");
      for (const id of ACCENT_PRESET_IDS) {
        await pick(page, id);
        await expect.poll(() => accentVar(page)).toBe(hexToTriplet(presetPalette(id as AccentPresetId)[scheme].accent));
        await axe(page, `${id} ${scheme}`);
        await shotOf(page.locator('[data-testid="accent-selector"]'), `paleta-${id}-${scheme}`);
        if (id === "blue" || id === "graphite") await shot(page, `painel-aparencia-${id}-${scheme}`);
      }
    }
  });
});

test.describe("paleta de destaque: master", () => {
  test("o master tem a própria paleta e o logo da Only Seller continua vermelho; as duas áreas não se afetam", async ({ page }) => {
    test.setTimeout(240_000);
    const managerId = (await query("select id from auth.users where email = $1", [roleEmail("MANAGER")])).rows[0].id as string;
    await login(page, roleEmail("MANAGER"));

    // 1) Como lojista, escolhe azul no painel.
    await page.goto("/painel/configuracoes/painel");
    await pick(page, "blue");
    await save(page, "blue");

    await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
    try {
      // 2) O master NÃO herda o azul do lojista: continua no vermelho padrão, e o logo é vermelho.
      await page.goto("/master/configuracoes");
      const main = page.getByRole("main");
      await expect(page.locator("[data-master]")).toHaveAttribute("data-accent", "red");
      expect(await accentVar(page)).toBe("223 46 34");
      await expect(main.getByTestId("master-accent")).toBeVisible();
      await expect(main.getByTestId("accent-option-store")).toHaveCount(0); // "minha loja" é só do lojista
      await expect(main.getByText("Paleta padrão do painel do lojista")).toBeVisible();
      await expect(main.getByText("Paleta padrão do master")).toBeVisible();

      // 3) Escolhe grafite no master: vale no master, o logo segue vermelho, o painel do lojista segue no azul.
      await pick(page, "graphite");
      await main.getByTestId("accent-save").click();
      await expect(page.locator("[data-master]")).toHaveAttribute("data-accent", "graphite", { timeout: 15_000 });
      const cookies = await accentCookies(page);
      expect(cookies.map((cookie) => cookie.name.replace(/[0-9a-f-]{36}$/, "<id>")).sort()).toEqual(["os_accent_m_<id>", "os_accent_p_<id>"]);
      const brand = page.locator('[data-testid="master-brand"]:visible').first();
      const tagFill = await brand.locator("svg path").nth(2).evaluate((el) => getComputedStyle(el).fill);
      expect(tagFill).toBe("rgb(223, 46, 34)");
      await shot(page, "master-configuracoes-grafite");
      await page.reload();
      await expect(page.locator("[data-master]")).toHaveAttribute("data-accent", "graphite");

      await page.goto("/painel");
      await expect(shell(page)).toHaveAttribute("data-accent", "blue");
    } finally {
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
      await page.context().clearCookies({ name: /^os_accent_/ });
    }
  });

  test("axe AA nos dois temas na tela de configurações do master com o seletor", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "Uma rodada basta: o seletor é o mesmo componente do painel, já coberto nos 3 perfis.");
    const managerId = (await query("select id from auth.users where email = $1", [roleEmail("MANAGER")])).rows[0].id as string;
    await login(page, roleEmail("MANAGER"));
    await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
    try {
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/master/configuracoes");
        await expect(page.getByRole("main").getByTestId("master-accent")).toBeVisible();
        await axe(page, `master configurações ${scheme}`);
      }
    } finally {
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
  });
});
