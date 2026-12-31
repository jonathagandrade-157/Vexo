import { randomBytes } from "node:crypto";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

import { localAuthEmail, syntheticDocument } from "./local-auth-mail";
import { imageFile, query, visual, watchErrors } from "./local-commerce";

/**
 * JON-260 — cronômetro da aposta "loja em 10 minutos".
 *
 * Do cadastro à vitrine pública com 1 produto vendável (preço, foto, estoque 1),
 * pelo celular (360 px), conta nova e dados sintéticos, só no Supabase local.
 * O fluxo passa por todas as regras reais, inclusive a confirmação do e-mail:
 * nada aqui afrouxa e-mail, senha, aceite, documento ou RLS.
 *
 * Por etapa, mede: tempo da máquina; telas; campos obrigatórios preenchidos;
 * campos exibidos (inclui os opcionais); toques; escolhas; fotos; e a profundidade
 * (até onde a pessoa rola, em telas de 800 px, para chegar ao último campo
 * obrigatório). Só o que o teste precisou tocar conta como obrigatório: se a
 * tela passar a exigir mais um campo, o teste falha antes de chegar ao fim.
 *
 * O tempo da máquina NÃO é o de uma pessoa. O tempo humano é uma estimativa por
 * conta fixa, e as constantes ficam aqui, à vista:
 *   - conta da ordem: 3 s por campo simples; 10 s por foto ou escolha;
 *   - conta ampliada (suposição nossa, não medida): + 2 s por toque, + 4 s por
 *     tela lida, + 45 s uma vez para ir ao e-mail e voltar.
 *
 * O orçamento (BUDGET) é o teto da linha de base atual. Falha se o número de
 * telas, campos obrigatórios, toques, a profundidade do produto ou o tempo
 * humano estimado subir. Quando uma etapa melhora, o orçamento desce junto,
 * na mesma mudança. Ver docs/runbooks/loja-em-10-minutos.md.
 */

const HUMAN = { field: 3, choice: 10, photo: 10, tap: 2, screen: 4, emailRoundTrip: 45 } as const;
const VIEWPORT = { width: 360, height: 800 } as const;

export const BUDGET = {
  screens: 9,
  fields: 9,
  taps: 8,
  humanSeconds: 37,
  humanExtendedSeconds: 134,
  /** o último campo obrigatório e o botão "Publicar produto" cabem na primeira tela de 800 px: nada para rolar (JON-272; era 2,25) */
  productDepth: 1,
  /** controles de formulário visíveis na criação do produto, com "Mais detalhes" recolhido (JON-272; eram 13) */
  productShown: 5,
} as const;

type Tally = {
  name: string;
  ms: number;
  screens: string[];
  fields: number;
  shown: number;
  taps: number;
  choices: number;
  photos: number;
  depth: number;
  external: boolean;
};

class Stopwatch {
  readonly rows: Tally[] = [];
  private current: Tally | null = null;
  private started = 0;
  constructor(readonly page: Page) {}

  async step(name: string, run: () => Promise<void>) {
    this.current = { name, ms: 0, screens: [], fields: 0, shown: 0, taps: 0, choices: 0, photos: 0, depth: 0, external: false };
    this.started = Date.now();
    await run();
    this.current.ms = Date.now() - this.started;
    this.rows.push(this.current);
    this.current = null;
  }
  private get t() {
    if (!this.current) throw new Error("fora de uma etapa");
    return this.current;
  }
  /** Declara a tela vista (título) e conta os controles que ela mostra. */
  async screen(heading?: RegExp) {
    const main = this.page.getByRole("main");
    const title = (heading ? main.getByRole("heading", { name: heading }) : main.getByRole("heading", { level: 1 })).first();
    await expect(title).toBeVisible();
    const label = (await title.textContent())!.trim();
    if (!this.t.screens.includes(label)) {
      this.t.screens.push(label);
      this.t.shown += await main.locator("input:not([type=hidden]), select, textarea").evaluateAll(
        (nodes) => nodes.filter((n) => (n as HTMLElement).checkVisibility?.() !== false && !(n as HTMLInputElement).disabled && n.getAttribute("aria-hidden") !== "true").length,
      );
    }
  }
  /** Tela fora do produto (o app de e-mail): conta como tela e como ida e volta. */
  external(label: string) {
    this.t.screens.push(label);
    this.t.external = true;
  }
  /** Quanto a pessoa precisa rolar para alcançar este controle (fundo do elemento visível mais próximo / altura da janela). */
  private async reach(target: Locator) {
    const bottom = await target.evaluate((el) => {
      let node: Element | null = el;
      while (node && node.getBoundingClientRect().height === 0) node = node.parentElement;
      const rect = (node ?? el).getBoundingClientRect();
      return rect.bottom + window.scrollY;
    });
    this.t.depth = Math.max(this.t.depth, bottom / VIEWPORT.height);
  }
  async fill(target: Locator, value: string) {
    await target.fill(value);
    this.t.fields += 1;
    await this.reach(target);
  }
  async accept(target: Locator) {
    await target.check();
    this.t.fields += 1;
    await this.reach(target);
  }
  async photo(target: Locator, file: Awaited<ReturnType<typeof imageFile>>, trigger: Locator) {
    await target.setInputFiles(file);
    this.t.photos += 1;
    await this.reach(trigger);
  }
  async tap(target: Locator) {
    await target.click();
    this.t.taps += 1;
  }
  /** Toque num botão que também precisa estar à vista sem rolar: a profundidade conta o fundo dele. */
  async tapReached(target: Locator) {
    await this.reach(target);
    await this.tap(target);
  }
}

const humanSeconds = (r: Pick<Tally, "fields" | "choices" | "photos">) => r.fields * HUMAN.field + r.choices * HUMAN.choice + r.photos * HUMAN.photo;
const humanExtendedSeconds = (r: Tally) => humanSeconds(r) + r.taps * HUMAN.tap + r.screens.length * HUMAN.screen + (r.external ? HUMAN.emailRoundTrip : 0);

function totals(rows: Tally[]) {
  const sum = (pick: (r: Tally) => number) => rows.reduce((total, r) => total + pick(r), 0);
  return {
    ms: sum((r) => r.ms),
    screens: sum((r) => r.screens.length),
    fields: sum((r) => r.fields),
    shown: sum((r) => r.shown),
    taps: sum((r) => r.taps),
    choices: sum((r) => r.choices),
    photos: sum((r) => r.photos),
    humanSeconds: sum(humanSeconds),
    humanExtendedSeconds: sum(humanExtendedSeconds),
  };
}

function table(rows: Tally[]) {
  const header =
    "| Etapa | Máquina (s) | Telas | Campos obrigatórios | Campos exibidos | Toques | Fotos | Profundidade (telas) | Humano, conta da ordem (s) | Humano ampliado (s) |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|";
  const lines = rows.map(
    (r) =>
      `| ${r.name} | ${(r.ms / 1000).toFixed(1)} | ${r.screens.length} | ${r.fields} | ${r.shown} | ${r.taps} | ${r.photos} | ${r.depth ? r.depth.toFixed(1) : "-"} | ${humanSeconds(r)} | ${humanExtendedSeconds(r)} |`,
  );
  const t = totals(rows);
  lines.push(`| **Total** | ${(t.ms / 1000).toFixed(1)} | ${t.screens} | ${t.fields} | ${t.shown} | ${t.taps} | ${t.photos} | | ${t.humanSeconds} | ${t.humanExtendedSeconds} |`);
  return `${header}\n${lines.join("\n")}`;
}

test.describe("loja em 10 minutos (cronômetro)", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test.skip(process.env.E2E_EMAIL_CONFIRMATION !== "1", "Precisa da confirmação de e-mail ligada (como em produção).");

  test("do cadastro à vitrine com 1 produto vendável, a 360 px", async ({ page }, info: TestInfo) => {
    test.setTimeout(240_000);
    const errors = watchErrors(page);
    const nonce = randomBytes(5).toString("hex");
    const email = `loja10-${nonce}@example.test`;
    const password = `Loja-dez-${nonce}-A9!`;
    const cpf = syntheticDocument(randomBytes(9));
    const storeName = `Loja Dez ${nonce}`;
    const productName = `Produto Dez ${nonce}`;
    const watch = new Stopwatch(page);
    await page.setViewportSize(VIEWPORT);
    const main = page.getByRole("main");
    const shot = (label: string) => visual(page, info, label);

    await watch.step("1. Conta (e-mail, senha, aceite)", async () => {
      await page.goto("/cadastro");
      await watch.screen();
      await watch.fill(page.getByLabel("E-mail", { exact: true }), email);
      await watch.fill(page.getByLabel("Senha", { exact: true }), password);
      await watch.accept(page.locator('input[name="acceptTerms"]'));
      await shot("1-conta");
      await watch.tap(page.getByRole("button", { name: "Continuar", exact: true }));
    });

    await watch.step("2. Confirmar o e-mail (app de e-mail e volta)", async () => {
      await expect(main.getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();
      watch.external("E-mail de confirmação");
      const mail = await localAuthEmail(email);
      await page.goto(mail.link);
      await expect(page).toHaveURL(/\/cadastro\?confirmed=1$/);
    });

    await watch.step("3. Dados da loja (nome, loja, telefone, documento)", async () => {
      await watch.screen();
      await watch.fill(page.getByLabel("Nome completo", { exact: true }), "Lojista Dez");
      await watch.fill(page.getByLabel("Nome da loja", { exact: true }), storeName);
      await watch.fill(page.getByLabel("Telefone", { exact: true }), "11988887777");
      await watch.fill(page.getByLabel("CPF / CNPJ", { exact: true }), cpf);
      await shot("3-loja");
      await watch.tap(page.getByRole("button", { name: "Começar teste grátis", exact: true }));
      await expect(page).toHaveURL(/\/trial\/sucesso\?tenant=/);
    });

    await watch.step("4. Teste grátis iniciado → configurar a loja", async () => {
      await watch.screen();
      await shot("4-sucesso");
      await watch.tap(main.getByRole("button", { name: /Configurar minha loja/ }));
      // Sem a tela de escolha única "Loja online": cai direto na primeira etapa que pede algo.
      await expect(page).toHaveURL(/\/onboarding\/seu-negocio$/);
    });

    await watch.step("5. Onboarding: Seu negócio (pular)", async () => {
      await watch.screen(/Conte um pouco sobre sua marca/);
      await shot("5-seu-negocio");
      await watch.tap(main.getByRole("button", { name: /^Pular por enquanto/ }));
    });

    await watch.step("6. Onboarding: Revisar loja (pular)", async () => {
      await watch.screen();
      await shot("6-revisar");
      await watch.tap(main.getByRole("button", { name: /^Pular por enquanto/ }));
    });

    await watch.step("7. Onboarding: Publicar", async () => {
      await watch.screen();
      await shot("7-publicar");
      await watch.tap(main.getByRole("button", { name: /Publicar loja/ }));
      await expect(page).toHaveURL(/\/painel$/);
    });

    await watch.step("8. Painel (abrir o primeiro produto)", async () => {
      await watch.screen();
      await shot("8-painel");
      await watch.tap(main.getByRole("link", { name: "Cadastrar produto" }).first());
      await expect(page).toHaveURL(/\/painel\/produtos\/novo$/);
    });

    await watch.step("9. Produto (nome, preço, estoque, foto)", async () => {
      await watch.screen();
      await watch.fill(page.getByLabel("Nome do produto", { exact: true }), productName);
      await watch.fill(page.getByLabel("Preço de venda", { exact: true }), "49.9");
      // O estoque já vem com 1: quem vende uma peça não digita nada (a conferência no banco, abaixo, prova que gravou 1).
      await expect(page.getByLabel("Quantidade em estoque", { exact: true })).toHaveValue("1");
      await watch.photo(page.locator('input[type="file"]').first(), await imageFile(page), main.getByLabel("Adicionar imagens", { exact: true }));
      await shot("9-produto");
      await watch.tapReached(page.getByRole("button", { name: "Publicar produto", exact: true }));
      await expect(page).toHaveURL(/\/painel\/produtos\/[a-f0-9-]+\/editar$/);
    });

    // Conferência (não conta como etapa da pessoa): produto ativo, com preço, foto e estoque 1, visível na vitrine pública.
    await shot("10-produto-salvo");
    const tenant = (await query("select t.slug, t.id from public.tenants t join auth.users u on u.id = t.created_by where u.email = $1", [email])).rows[0] as { slug: string; id: string };
    const product = (await query("select p.id, p.status, p.price::float8 price, p.main_image, (select coalesce(sum(stock_quantity),0)::int from public.product_inventory i where i.product_id = p.id) stock from public.products p where p.tenant_id = $1 and p.name = $2", [tenant.id, productName])).rows[0];
    expect(product).toMatchObject({ status: "active", price: 49.9, stock: 1 });
    expect(product.main_image).toBeTruthy();
    // O que a tela "Loja online" gravava continua gravado, pela mesma regra (RLS e etapa 'segmento').
    expect((await query("select business_type from public.tenants where id = $1", [tenant.id])).rows[0].business_type).toBe("ecommerce");
    expect((await query("select status from public.onboarding_progress where tenant_id = $1 and step_key = 'segmento'", [tenant.id])).rows[0]?.status).toBe("completed");
    await page.goto("/loja/" + tenant.slug);
    await expect(page.getByRole("main").getByText(productName).first()).toBeVisible();
    await expect(page.getByRole("main")).toContainText("49,90");
    await shot("11-vitrine");

    const result = table(watch.rows);
    await info.attach("cronometro.md", { body: result, contentType: "text/markdown" });
    console.log("JON260_TABLE_START\n" + result + "\nJON260_TABLE_END");
    const t = totals(watch.rows);
    const productRow = watch.rows.find((r) => r.name.startsWith("9."))!;
    console.log("JON260_TOTALS " + JSON.stringify({ ...t, productDepth: Number(productRow.depth.toFixed(2)) }));

    // Orçamento: a linha de base só pode descer. (soft: mostra todos os tetos furados de uma vez)
    expect(t.ms, "a máquina precisa terminar a jornada em menos de 10 minutos").toBeLessThan(600_000);
    expect.soft(t.screens, "telas").toBeLessThanOrEqual(BUDGET.screens);
    expect.soft(t.fields, "campos obrigatórios").toBeLessThanOrEqual(BUDGET.fields);
    expect.soft(t.taps, "toques").toBeLessThanOrEqual(BUDGET.taps);
    expect.soft(t.humanSeconds, "tempo humano estimado (conta da ordem)").toBeLessThanOrEqual(BUDGET.humanSeconds);
    expect.soft(t.humanExtendedSeconds, "tempo humano estimado (conta ampliada)").toBeLessThanOrEqual(BUDGET.humanExtendedSeconds);
    expect.soft(productRow.depth, "profundidade do último campo obrigatório e do botão Publicar produto (telas de 800 px)").toBeLessThanOrEqual(BUDGET.productDepth);
    expect.soft(productRow.shown, "campos exibidos na criação do produto (Mais detalhes recolhido)").toBeLessThanOrEqual(BUDGET.productShown);
    expect(errors).toEqual([]);
  });

  test("quem chega direto em /onboarding ainda vê a tela 'Loja online' e ela grava o mesmo", async ({ page }) => {
    test.setTimeout(120_000);
    const nonce = randomBytes(5).toString("hex");
    const email = `loja10-direto-${nonce}@example.test`;
    await page.setViewportSize(VIEWPORT);
    await page.goto("/cadastro");
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Senha", { exact: true }).fill(`Loja-dez-${nonce}-A9!`);
    await page.locator('input[name="acceptTerms"]').check();
    await page.getByRole("button", { name: "Continuar", exact: true }).click();
    await expect(page.getByRole("main").getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();
    await page.goto((await localAuthEmail(email)).link);
    await page.getByLabel("Nome completo", { exact: true }).fill("Lojista Direto");
    await page.getByLabel("Nome da loja", { exact: true }).fill(`Loja Direta ${nonce}`);
    await page.getByLabel("Telefone", { exact: true }).fill("11988887777");
    await page.getByLabel("CPF / CNPJ", { exact: true }).fill(syntheticDocument(randomBytes(9)));
    await page.getByRole("button", { name: "Começar teste grátis", exact: true }).click();
    await expect(page).toHaveURL(/\/trial\/sucesso\?tenant=/);

    await page.goto("/onboarding");
    await expect(page).toHaveURL(/\/onboarding\/segmento$/);
    await expect(page.getByRole("main").getByRole("heading", { level: 1, name: "Vamos configurar sua loja online" })).toBeVisible();
    await page.getByRole("main").getByRole("button", { name: /^Continuar/ }).click();
    await expect(page).toHaveURL(/\/onboarding\/seu-negocio$/);
    const saved = (
      await query(
        `select t.business_type, (select status from public.onboarding_progress p where p.tenant_id = t.id and p.step_key = 'segmento') segmento
           from public.tenants t join auth.users u on u.id = t.created_by where u.email = $1`,
        [email],
      )
    ).rows[0];
    expect(saved).toEqual({ business_type: "ecommerce", segmento: "completed" });
  });
});
