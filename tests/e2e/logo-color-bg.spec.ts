import { deflateSync } from "node:zlib";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { ACCENT_PRESET_IDS, deriveAccentPalette, hexToTriplet, presetPalette, tintedSurfaces } from "../../features/theme/accent";
import { actionRequest, hydrated, login, query, replayAction, tenantId, watchErrors } from "./local-commerce";

/**
 * J-3 — cor sugerida pelo logo e fundo com toque leve. Supabase local descartável, dados sintéticos, 3 perfis.
 * As chaves `logo_color_suggestion` e `soft_background` são um rascunho da janela (docs/drafts/logo-color.sql) que só o
 * supabase-http aplica (E2E_APPLY_SQL_DRAFTS=1); sem elas as duas funções ficam desligadas e os testes avisam que pularam.
 * Com J3_SHOTS=<pasta>, grava capturas (só para revisão visual; nada vai para o repositório).
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const roleEmail = (role: string) => (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>)[role]!;
const main = (page: Page) => page.getByRole("main");
/** O campo de arquivo do logo (a tela tem outro, do banner): o do rótulo "Enviar logo"/"Substituir". */
const logoInput = (page: Page) => main(page).locator("label", { hasText: /^(Enviar logo|Substituir)$/ }).locator('input[type="file"]');
const shell = (page: Page) => page.locator("[data-panel]");
const cssVar = (page: Page, name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const NEEDS_DRAFT = "Rascunho docs/drafts/logo-color.sql não aplicado (E2E_APPLY_SQL_DRAFTS=1 só nas partes do supabase-http).";
const draftApplied = async () =>
  Boolean((await query("select count(*) = 2 as ok from public.features where key in ('logo_color_suggestion', 'soft_background')")).rows[0].ok);

function crc32(buffer: Buffer): number {
  let crc = ~0;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
/** PNG RGBA sintético 64x64: `pick(x, y)` devolve [r,g,b,a]. Sem dependência: só zlib. */
function png(pick: (x: number, y: number) => [number, number, number, number]): Buffer {
  const size = 64;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) raw.set(pick(x, y), y * (size * 4 + 1) + 1 + x * 4);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
/** Logo de três faixas: vermelho (maior), verde e azul, sobre fundo transparente. */
const COLORFUL = png((x) => (x < 24 ? [220, 38, 38, 255] : x < 44 ? [22, 163, 74, 255] : [37, 99, 235, 255]));
/** Logo preto e branco (sem cor marcante). */
const MONO = png((x, y) => ((x + y) % 16 < 8 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
const file = (name: string, buffer: Buffer) => ({ name, mimeType: "image/png", buffer });

async function shot(page: Page, name: string) {
  const dir = process.env.J3_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-${name}.png`, fullPage: true });
}
async function shotOf(target: ReturnType<Page["locator"]>, name: string) {
  const dir = process.env.J3_SHOTS;
  if (dir) await target.screenshot({ path: `${dir}/${test.info().project.name}-${name}.png` });
}

/** Guarda a aparência da loja e devolve a função que a restaura (o logo enviado no teste sai do banco). */
async function snapshotAppearance() {
  const tid = await tenantId();
  const before = (await query("select logo_url, primary_color from public.tenants where id = $1", [tid])).rows[0] as { logo_url: string | null; primary_color: string | null };
  return async () => {
    await query("update public.tenants set logo_url = $2, primary_color = $3 where id = $1", [tid, before.logo_url, before.primary_color]);
  };
}

async function openAppearance(page: Page) {
  await login(page);
  await page.goto("/painel/aparencia");
  await expect(main(page).getByRole("heading", { name: "Aparência", exact: true })).toBeVisible();
  await hydrated(logoInput(page));
}

test.describe("cor sugerida pelo logo (J-3 A)", () => {
  test.beforeEach(async () => { test.skip(!(await draftApplied()), NEEDS_DRAFT); });

  test("logo colorido → 3 sugestões → nada muda até confirmar → confirmar grava e 'minha loja' usa a cor", async ({ page }) => {
    test.setTimeout(240_000);
    const errors = watchErrors(page);
    const restore = await snapshotAppearance();
    const tid = await tenantId();
    try {
      await openAppearance(page);
      const primaryBefore = (await query("select primary_color from public.tenants where id = $1", [tid])).rows[0].primary_color as string | null;
      await logoInput(page).setInputFiles(file("logo-colorido.png", COLORFUL));

      const options = main(page).getByTestId("logo-color-option");
      await expect(options).toHaveCount(3, { timeout: 20_000 });
      await expect(options.nth(0)).toContainText("#DC2626");
      await expect(options.nth(1)).toContainText("#16A34A");
      await expect(options.nth(2)).toContainText("#2563EB");
      await shot(page, "logo-sugestoes");

      // Sugerir não grava nada: a cor da loja só muda depois do clique em "Usar esta cor".
      expect((await query("select primary_color from public.tenants where id = $1", [tid])).rows[0].primary_color).toBe(primaryBefore);
      await options.nth(1).getByTestId("logo-color-use").click();
      await expect(main(page).getByTestId("logo-color-message")).toContainText("Cor da loja atualizada");
      await expect.poll(async () => (await query("select primary_color from public.tenants where id = $1", [tid])).rows[0].primary_color).toBe("#16A34A");
      await expect(options.nth(1).getByTestId("logo-color-use")).toHaveText("Cor atual da loja");

      // "Usar as cores da minha loja" passa a derivar do verde do logo (tom ajustado para AA quando precisa).
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto("/painel/configuracoes/painel");
      const option = main(page).getByTestId("accent-option-store");
      await hydrated(option.locator("input"));
      await option.click();
      await main(page).getByTestId("accent-save").click();
      await expect(shell(page)).toHaveAttribute("data-accent", "store", { timeout: 15_000 });
      await expect.poll(() => cssVar(page, "--color-accent")).toBe(hexToTriplet(deriveAccentPalette("#16A34A").light.accent));
      expect(errors).toEqual([]);
    } finally {
      await restore();
      await page.context().clearCookies();
    }
  });

  test("logo preto e branco: nenhuma sugestão, explica e pede para escolher; nada é salvo", async ({ page }) => {
    test.setTimeout(180_000);
    const restore = await snapshotAppearance();
    const tid = await tenantId();
    try {
      await openAppearance(page);
      const before = (await query("select primary_color from public.tenants where id = $1", [tid])).rows[0].primary_color;
      await logoInput(page).setInputFiles(file("logo-pb.png", MONO));
      await expect(main(page).getByTestId("logo-color-none")).toContainText("Não encontramos uma cor marcante");
      await expect(main(page).getByTestId("logo-color-option")).toHaveCount(0);
      expect((await query("select primary_color from public.tenants where id = $1", [tid])).rows[0].primary_color).toBe(before);
      await shot(page, "logo-sem-cor");
    } finally {
      await restore();
    }
  });
});

test.describe("fundo com toque leve (J-3 B)", () => {
  test.beforeEach(async () => { test.skip(!(await draftApplied()), NEEDS_DRAFT); });

  test("neutro é o padrão; toque leve mostra a prévia, salva por pessoa, vem do servidor (sem JS, sem piscar) e não tinge os cartões", async ({ page, browser }) => {
    test.setTimeout(240_000);
    const errors = watchErrors(page);
    await page.emulateMedia({ colorScheme: "light" });
    await login(page);
    await page.goto("/painel/configuracoes/painel");
    await expect(main(page).getByTestId("bg-tint-selector")).toBeVisible();
    await hydrated(main(page).getByTestId("bg-tint-option-soft").locator("input"));
    await expect(shell(page)).toHaveAttribute("data-bg-tint", "neutral");
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    const panelBefore = await cssVar(page, "--color-panel");

    // Prévia: o fundo muda na hora, sem salvar (nenhum cookie), e descartar volta ao neutro.
    await main(page).getByTestId("bg-tint-option-soft").click();
    const red = tintedSurfaces(presetPalette("red"), "light");
    await expect.poll(() => cssVar(page, "--color-background")).toBe(hexToTriplet(red.background));
    expect((await page.context().cookies()).filter((c) => c.name.startsWith("os_bg_"))).toEqual([]);
    await main(page).getByTestId("accent-discard").click();
    await expect(shell(page)).toHaveAttribute("data-bg-tint", "neutral");
    await expect.poll(() => cssVar(page, "--color-background")).toBe("255 255 255");

    // Salvar: vale após recarregar; o cartão (--color-panel) continua exatamente igual.
    await main(page).getByTestId("bg-tint-option-soft").click();
    await main(page).getByTestId("accent-save").click();
    await expect.poll(async () => (await page.context().cookies()).some((c) => c.name.startsWith("os_bg_p_") && c.value === "soft")).toBe(true);
    await page.reload();
    await expect(shell(page)).toHaveAttribute("data-bg-tint", "soft");
    expect(await cssVar(page, "--color-background")).toBe(hexToTriplet(red.background));
    expect(await cssVar(page, "--color-panel")).toBe(panelBefore);
    await expect(page.locator("body")).not.toHaveCSS("background-color", "rgb(255, 255, 255)");
    await shot(page, "fundo-toque-leve-claro");

    // O primeiro quadro já sai tingido (HTML do servidor) e funciona com JavaScript desligado.
    const html = await (await page.context().request.get("/painel")).text();
    expect(html).toContain('data-bg-tint="soft"');
    const noJs = await browser.newContext({ javaScriptEnabled: false, storageState: await page.context().storageState(), colorScheme: "light" });
    try {
      const plain = await noJs.newPage();
      await plain.goto("/painel");
      await expect(plain.locator("[data-panel]")).toHaveAttribute("data-bg-tint", "soft");
      // Sem JavaScript não há `data-theme`: o CSS base é o escuro, então o toque leve que vale é o do escuro.
      expect(await plain.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-background").trim())).toBe(hexToTriplet(tintedSurfaces(presetPalette("red"), "dark").background));
    } finally {
      await noJs.close();
    }

    // Outra pessoa (outro cookie) continua no neutro.
    const other = await browser.newContext({ colorScheme: "light" });
    try {
      const otherPage = await other.newPage();
      await login(otherPage, roleEmail("MANAGER"));
      await expect(otherPage.locator("[data-panel]")).toHaveAttribute("data-bg-tint", "neutral");
    } finally {
      await other.close();
    }

    // Volta ao neutro e limpa.
    await page.goto("/painel/configuracoes/painel");
    await hydrated(main(page).getByTestId("bg-tint-option-neutral").locator("input"));
    await main(page).getByTestId("bg-tint-option-neutral").click();
    await main(page).getByTestId("accent-save").click();
    await expect(shell(page)).toHaveAttribute("data-bg-tint", "neutral", { timeout: 15_000 });
    expect(errors).toEqual([]);
  });

  test("toque leve em todas as paletas e nos dois temas: valor calculado, cartão intacto, axe AA", async ({ page }, info) => {
    test.setTimeout(420_000);
    await login(page);
    await page.goto("/painel/configuracoes/painel");
    await hydrated(main(page).getByTestId("bg-tint-option-soft").locator("input"));
    await main(page).getByTestId("bg-tint-option-soft").click();
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      for (const id of ACCENT_PRESET_IDS) {
        await main(page).getByTestId(`accent-option-${id}`).click();
        const surfaces = tintedSurfaces(presetPalette(id), theme);
        await expect.poll(() => cssVar(page, "--color-background")).toBe(hexToTriplet(surfaces.background));
        expect(await cssVar(page, "--color-panel")).toBe(theme === "light" ? "255 255 255" : "10 10 10");
        await shotOf(main(page).getByTestId("accent-selector"), `fundo-${id}-${theme}-toque-leve`);
      }
      // Mesma tela com o fundo neutro, para comparar.
      await main(page).getByTestId("bg-tint-option-neutral").click();
      await main(page).getByTestId("accent-option-blue").click();
      await shotOf(main(page).getByTestId("accent-selector"), `fundo-blue-${theme}-neutro`);
      await main(page).getByTestId("bg-tint-option-soft").click();
      if (info.project.name === "chromium") {
        await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
        const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
        expect(result.violations.map((v) => `${theme}: ${v.id} ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
      }
    }
    await shot(page, "fundo-toque-leve-escuro");
  });

  test("master: escolhe o fundo da própria área e o do lojista não muda", async ({ page }) => {
    test.setTimeout(240_000);
    const managerId = (await query("select id from auth.users where email = $1", [roleEmail("MANAGER")])).rows[0].id as string;
    await page.emulateMedia({ colorScheme: "light" });
    await login(page, roleEmail("MANAGER"));
    await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
    try {
      await page.goto("/master/configuracoes");
      const selector = main(page).getByTestId("master-accent");
      await hydrated(selector.getByTestId("bg-tint-option-soft").locator("input"));
      await selector.getByTestId("bg-tint-option-soft").click();
      await selector.getByTestId("accent-save").click();
      await expect(page.locator("[data-master]")).toHaveAttribute("data-bg-tint", "soft", { timeout: 15_000 });
      await shot(page, "master-fundo-toque-leve");
      await page.goto("/painel");
      await expect(shell(page)).toHaveAttribute("data-bg-tint", "neutral");
      await page.goto("/master/configuracoes");
      await hydrated(main(page).getByTestId("master-accent").getByTestId("bg-tint-option-neutral").locator("input"));
      await main(page).getByTestId("master-accent").getByTestId("bg-tint-option-neutral").click();
      await main(page).getByTestId("master-accent").getByTestId("accent-save").click();
      await expect(page.locator("[data-master]")).toHaveAttribute("data-bg-tint", "neutral", { timeout: 15_000 });
    } finally {
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
  });
});

test.describe("controle do master (J-3)", () => {
  test.beforeEach(async () => { test.skip(!(await draftApplied()), NEEDS_DRAFT); });

  test("master desliga → some para a loja do plano (cor pelo logo e fundo); o servidor recusa; liga de novo → volta", async ({ page, browser }) => {
    test.setTimeout(360_000);
    const restore = await snapshotAppearance();
    const tid = await tenantId();
    const planId = (await query("select plan_id from public.subscriptions where tenant_id = $1", [tid])).rows[0].plan_id as string;
    const managerId = (await query("select id from auth.users where email = $1", [roleEmail("MANAGER")])).rows[0].id as string;
    const enabled = async (key: string) =>
      Boolean((await query("select exists (select 1 from public.plan_features pf join public.features f on f.id = pf.feature_id where pf.plan_id = $1 and f.key = $2) as on", [planId, key])).rows[0].on);
    const context = await browser.newContext();
    const masterPage = await context.newPage();
    const checkbox = (name: string) => main(masterPage).locator("label", { hasText: name }).locator('input[type="checkbox"]');
    const setFeature = async (name: string, key: string, on: boolean) => {
      await masterPage.goto(`/master/planos/${planId}`);
      await hydrated(checkbox(name));
      if (on) await checkbox(name).check();
      else await checkbox(name).uncheck();
      await expect.poll(() => enabled(key), { message: `o master salvou ${key}=${on}` }).toBe(on);
    };
    try {
      expect(await enabled("logo_color_suggestion")).toBe(true);
      expect(await enabled("soft_background")).toBe(true);
      await openAppearance(page);
      await logoInput(page).setInputFiles(file("logo-colorido.png", COLORFUL));
      await expect(main(page).getByTestId("logo-color-option")).toHaveCount(3, { timeout: 20_000 });
      // Pedido real da confirmação, guardado para tentar de novo com a função desligada.
      const confirmRequest = actionRequest(page);
      await main(page).getByTestId("logo-color-option").nth(2).getByTestId("logo-color-use").click();
      const sent = await confirmRequest;
      await expect.poll(async () => (await query("select primary_color from public.tenants where id = $1", [tid])).rows[0].primary_color).toBe("#2563EB");
      await query("update public.tenants set primary_color = '#DC2626' where id = $1", [tid]);

      await login(masterPage, roleEmail("MANAGER"));
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
      await masterPage.goto(`/master/planos/${planId}`);
      await shot(masterPage, "master-recursos-do-plano");
      await setFeature("Cor sugerida pelo logo", "logo_color_suggestion", false);
      await setFeature("Fundo com toque leve", "soft_background", false);

      // Loja do plano: nenhuma sugestão aparece, o seletor de fundo some e o servidor recusa a confirmação.
      await page.goto("/painel/aparencia");
      await hydrated(logoInput(page));
      await logoInput(page).setInputFiles(file("logo-colorido.png", COLORFUL));
      await expect(main(page).getByTestId("logo-color-suggestions")).toHaveCount(0);
      await page.goto("/painel/configuracoes/painel");
      await expect(main(page).getByTestId("accent-selector")).toBeVisible();
      await expect(main(page).getByTestId("bg-tint-selector")).toHaveCount(0);
      const refused = await replayAction(page, sent);
      expect(await refused.text()).toContain("não está disponível no seu plano");
      expect((await query("select primary_color from public.tenants where id = $1", [tid])).rows[0].primary_color).toBe("#DC2626");

      // Mesmo com o cookie "soft" de antes, o painel desenha neutro enquanto estiver desligado.
      const ownerId = (await query("select id from auth.users where email = $1", [process.env.E2E_OWNER_EMAIL!])).rows[0].id as string;
      await page.context().addCookies([{ name: `os_bg_p_${ownerId}`, value: "soft", url: "http://127.0.0.1:3100" }]);
      await page.goto("/painel");
      await expect(shell(page)).toHaveAttribute("data-bg-tint", "neutral");
      await shot(page, "master-desligado-painel-neutro");

      // Liga de novo: as duas voltam.
      await setFeature("Cor sugerida pelo logo", "logo_color_suggestion", true);
      await setFeature("Fundo com toque leve", "soft_background", true);
      await page.goto("/painel");
      await expect(shell(page)).toHaveAttribute("data-bg-tint", "soft");
      await page.goto("/painel/aparencia");
      await hydrated(logoInput(page));
      await logoInput(page).setInputFiles(file("logo-colorido.png", COLORFUL));
      await expect(main(page).getByTestId("logo-color-option")).toHaveCount(3, { timeout: 20_000 });
    } finally {
      for (const [name, key] of [["Cor sugerida pelo logo", "logo_color_suggestion"], ["Fundo com toque leve", "soft_background"]] as const) {
        if (!(await enabled(key))) await setFeature(name, key, true);
      }
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
      await restore();
      await context.close();
    }
  });
});
