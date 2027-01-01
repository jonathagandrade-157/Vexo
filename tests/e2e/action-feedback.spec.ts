/**
 * JON-222 etapa 9 — feedback das ações (Supabase local descartável, dados
 * sintéticos). Para cada ação: estado de processamento enquanto o servidor
 * não responde, sucesso só depois da resposta, falha de conexão com nova
 * tentativa (sem cair na tela de erro), sem disparo duplicado, contraste
 * do texto nos temas claro e escuro com cor de loja clara (e a faixa de
 * promoção do modelo editorial com cor clara e escura), e movimento
 * reduzido. Roda em desktop, Pixel 7 e 360 px (toque, sem hover). O teste
 * em aparelho físico fica registrado à parte.
 */
import { expect, test, type Page, type Route } from "@playwright/test";

import { hydrated, login, query, slug, tenantId, unique, watchErrors } from "./local-commerce";

const ADD_ERROR = "Não recebemos a resposta da loja. Confira o carrinho antes de tocar de novo.";
const UPDATE_ERROR = "Não recebemos a resposta da loja. Toque de novo para tentar.";

async function seedSimple(stock = 5) {
  const tid = await tenantId();
  const s = unique();
  const row = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,50,'active') returning id, slug", [tid, `Feedback ${s}`, "feedback-" + s])).rows[0] as { id: string; slug: string };
  await query("insert into public.product_inventory(tenant_id,product_id,stock_quantity) values($1,$2,$3)", [tid, row.id, stock]);
  return { ...row, name: `Feedback ${s}`, s };
}

const quantityOf = async (productId: string) =>
  Number((await query("select coalesce(sum(quantity),0)::int as q from public.cart_items where product_id = $1", [productId])).rows[0].q);

/** Intercepta só as chamadas de Server Action (POST com cabeçalho next-action). */
async function onAction(page: Page, handler: (route: Route) => Promise<void>) {
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.headers()["next-action"]) return handler(route);
    return route.fallback();
  });
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

async function press(page: Page, locator: import("@playwright/test").Locator, touch: boolean) {
  if (touch) await locator.tap();
  else await locator.click();
}

test.describe("feedback das ações (JON-222 etapa 9)", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("adicionar na página do produto: processando, sucesso após a resposta, falha com nova tentativa, sem duplicar", async ({ page }, info) => {
    const touch = Boolean(info.project.use.hasTouch);
    const errors = watchErrors(page);
    const p = await seedSimple();
    await page.goto(`/loja/${slug}/produto/${p.slug}`);
    const add = page.getByRole("button", { name: /adicionar ao carrinho/i });
    await hydrated(add); // antes da hidratação o botão envia o formulário pelo navegador: sem "Adicionando…" nem aviso

    // 1. Resposta segurada: botão desabilitado com "Adicionando…", nenhum sucesso antes da resposta, um envio só.
    const hold = gate();
    let posts = 0;
    await onAction(page, async (route) => {
      posts += 1;
      await hold.opened;
      await route.continue();
    });
    await press(page, add, touch);
    const pending = page.getByRole("button", { name: "Adicionando…" });
    await expect(pending).toBeDisabled();
    await pending.click({ force: true }).catch(() => undefined); // toque extra durante o envio
    await expect(page.getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toHaveCount(0);
    hold.open();
    await expect(page.getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
    expect(posts).toBe(1);
    await expect.poll(() => quantityOf(p.id)).toBe(1);
    await page.unroute("**/*");

    // 2. Conexão cai: mensagem com nova tentativa, a página continua de pé e nada muda no carrinho.
    await onAction(page, (route) => route.abort("failed"));
    await press(page, add, touch);
    await expect(page.getByRole("alert").filter({ hasText: ADD_ERROR })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Ops! Tivemos um problema." })).toHaveCount(0);
    await expect(add).toBeEnabled();
    expect(await quantityOf(p.id)).toBe(1);
    await page.unroute("**/*");

    // 3. Nova tentativa funciona.
    await press(page, add, touch);
    await expect(page.getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
    await expect.poll(() => quantityOf(p.id)).toBe(2);
    // A falha provocada aparece no console (o React registra o erro que o limite tratou); nenhum outro erro.
    expect(errors.filter((e) => !/Failed to load resource|net::ERR_FAILED|Failed to fetch/.test(e))).toEqual([]);
  });

  test("card da vitrine e carrinho: falha de conexão com nova tentativa", async ({ page }, info) => {
    const touch = Boolean(info.project.use.hasTouch);
    const p = await seedSimple();
    await page.goto(`/loja/${slug}?q=${p.s}`);
    const card = page.getByTestId("storefront-card").filter({ hasText: p.name });
    const add = card.getByRole("button", { name: `Adicionar ${p.name} ao carrinho` });

    await onAction(page, (route) => route.abort("failed"));
    await press(page, add, touch);
    await expect(card.getByRole("alert")).toHaveText(ADD_ERROR);
    expect(await quantityOf(p.id)).toBe(0);
    await page.unroute("**/*");
    await press(page, add, touch);
    await expect(card.getByRole("status")).toContainText("Adicionado.");
    await expect(card.getByRole("alert")).toHaveCount(0); // a nova tentativa limpa o aviso
    await expect.poll(() => quantityOf(p.id)).toBe(1);

    // Carrinho: "+" com a conexão caída mostra a mensagem; a nova tentativa leva ao valor certo (o valor final, não um incremento).
    await page.goto(`/loja/${slug}/carrinho`);
    const line = page.getByTestId("cart-item").filter({ hasText: p.name });
    await onAction(page, (route) => route.abort("failed"));
    await press(page, line.getByRole("button", { name: "Aumentar quantidade" }), touch);
    await expect(page.getByRole("alert").filter({ hasText: UPDATE_ERROR })).toBeVisible(); // aviso logo abaixo da linha
    await page.unroute("**/*");
    await press(page, line.getByRole("button", { name: "Aumentar quantidade" }), touch);
    await expect(line.getByTestId("cart-item-quantity")).toHaveText("Quantidade: 2");
    await expect.poll(() => quantityOf(p.id)).toBe(2);
    await expect(page.getByRole("heading", { name: "Ops! Tivemos um problema." })).toHaveCount(0);
  });

  test("contraste do texto sobre a cor da loja: tema claro e escuro, cor padrão e cor clara", async ({ page }) => {
    const tid = await tenantId();
    const before = (await query("select primary_color, storefront_template from public.tenants where id = $1", [tid])).rows[0] as { primary_color: string | null; storefront_template: string };
    const p = await seedSimple();
    const contrastOf = async (target: import("@playwright/test").Locator) =>
      target.evaluate((el) => {
        const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
        const lum = ([r, g, b]: number[]) => {
          const c = [r!, g!, b!].map((v) => {
            const x = v / 255;
            return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
        };
        let node: Element | null = el;
        let bg = rgb(getComputedStyle(el).backgroundColor);
        while (node && (bg.length < 3 || bg[3] === 0)) {
          node = node.parentElement;
          bg = node ? rgb(getComputedStyle(node).backgroundColor) : [255, 255, 255];
        }
        const fg = rgb(getComputedStyle(el).color);
        const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
        return (hi! + 0.05) / (lo! + 0.05);
      });
    const ratio = () => contrastOf(page.getByTestId("storefront-card").filter({ hasText: p.name }).getByRole("button", { name: `Adicionar ${p.name} ao carrinho` }));
    try {
      for (const template of ["commerce", "fashion", "minimal"]) {
        for (const color of [null, "#FDE047"]) {
          await query("update public.tenants set storefront_template = $2, primary_color = $3 where id = $1", [tid, template, color]);
          await page.goto(`/loja/${slug}?q=${p.s}&t=${template}${color ? "-light" : ""}`);
          expect(await ratio(), `${template} ${color ?? "padrão"}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      // Editorial com promoção: título, texto e card da faixa "Ofertas exclusivas" sobre a cor da loja.
      await query("update public.products set promotional_price = 40 where id = $1", [p.id]);
      for (const color of [null, "#FDE047", "#1E3A8A"]) {
        await query("update public.tenants set storefront_template = 'editorial', primary_color = $2 where id = $1", [tid, color]);
        await page.goto(`/loja/${slug}?t=editorial-${color ?? "padrao"}`);
        const promo = page.locator("#promocoes");
        await expect(promo.getByRole("heading", { name: "Ofertas exclusivas" })).toBeVisible();
        expect(await contrastOf(promo.getByRole("heading", { name: "Ofertas exclusivas" })), `editorial título ${color ?? "padrão"}`).toBeGreaterThanOrEqual(4.5);
        expect(await contrastOf(promo.getByText("Peças selecionadas com condição especial")), `editorial texto ${color ?? "padrão"}`).toBeGreaterThanOrEqual(4.5);
        const promoCard = promo.getByTestId("storefront-card").filter({ hasText: p.name });
        expect(await contrastOf(promoCard.getByRole("heading", { name: p.name })), `editorial card ${color ?? "padrão"}`).toBeGreaterThanOrEqual(4.5);
      }
    } finally {
      // A promoção aparece na home de qualquer busca: tirar para não contaminar os outros testes da vitrine.
      await query("update public.products set promotional_price = null where id = $1", [p.id]);
      await query("update public.tenants set storefront_template = $2, primary_color = $3 where id = $1", [tid, before.storefront_template, before.primary_color]);
    }
  });

  test("MASTER: confirmação com processando, falha com nova tentativa e movimento reduzido", async ({ page }, info) => {
    test.setTimeout(120000);
    const touch = Boolean(info.project.use.hasTouch);
    const manager = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const managerId = (await query("select id from auth.users where email = $1", [manager])).rows[0].id as string;
    const other = (await query("select id, slug, status from public.tenants where slug = $1", [process.env.E2E_OTHER_STOREFRONT_SLUG])).rows[0] as { id: string; slug: string; status: string };
    test.skip(!["active", "suspended"].includes(other.status), "precisa de loja ativa ou suspensa");
    const label = other.status === "suspended" ? "Reativar" : "Suspender";
    try {
      await login(page, manager);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/master");
      // Movimento reduzido: o indicador não desloca a seta.
      await expect(page.getByTestId("master-stat-card").first().locator("svg").last()).toHaveCSS("transition-property", "none");

      await page.goto(`/master/lojas?q=${other.slug}`);
      // Next 16 guarda rotas anteriores ocultas (<Activity>, display: none) no DOM: só a linha visível conta.
      const row = page.getByTestId("master-tenant-row").filter({ visible: true });
      const openConfirm = async () => {
        await press(page, row.getByTestId("master-row-menu"), touch);
        await press(page, page.getByRole("menuitem", { name: `${label} loja` }), touch);
      };
      await openConfirm();
      const dialog = page.getByRole("dialog");
      const confirm = dialog.getByRole("button", { name: label, exact: true });

      // Processando: "Aguarde…" desabilitado, sem sucesso antes da resposta; depois a conexão cai.
      const hold = gate();
      await onAction(page, async (route) => {
        await hold.opened;
        await route.abort("failed");
      });
      await press(page, confirm, touch);
      await expect(dialog.getByRole("button", { name: "Aguarde…" })).toBeDisabled();
      await expect(row.getByTestId("confirm-dialog-success")).toHaveCount(0);
      hold.open();
      await expect(dialog.getByRole("alert")).toContainText("Você pode tentar de novo.");
      expect((await query("select status from public.tenants where id = $1", [other.id])).rows[0].status).toBe(other.status);
      await page.unroute("**/*");

      // Nova tentativa: sucesso só depois da resposta, e o foco volta ao botão do menu.
      await press(page, confirm, touch);
      await expect(row.getByTestId("confirm-dialog-success")).toBeVisible();
      await expect(dialog).toBeHidden();
      await expect(row.getByTestId("master-row-menu")).toBeFocused();
      expect((await query("select status from public.tenants where id = $1", [other.id])).rows[0].status).not.toBe(other.status);
    } finally {
      const now = (await query("select status from public.tenants where id = $1", [other.id])).rows[0].status as string;
      if (now !== other.status) await query("select public.update_tenant_status($1, $2)", [other.id, other.status], managerId);
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
    }
  });
});
