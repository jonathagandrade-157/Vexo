/**
 * JON-222 "Meus pedidos": o comprador entra com o e-mail da compra e um
 * código. E-mails vão para o Resend falso em loopback (tests/e2e/resend-stub.mjs).
 */
import { createHash, randomBytes } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { addBuyerProduct, fillCheckout, otherSlug, query, resetCheckoutRateLimit, seedBuyerProduct, slug, unique, watchErrors } from "./local-commerce";

test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1" || !process.env.E2E_RESEND_STUB_URL, "Only disposable loopback services.");

const REJECTED = "Código incorreto ou vencido. Peça um novo.";

async function placeOrder(page: Page) {
  await resetCheckoutRateLimit();
  const item = await seedBuyerProduct(5);
  await addBuyerProduct(page, item.productSlug);
  const email = await fillCheckout(page);
  await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
  const orderId = new URL(page.url()).pathname.split("/").at(-1)!;
  const row = (await query("select order_number from public.orders where id = $1", [orderId])).rows[0];
  return { email, orderNumber: row.order_number as string };
}

async function codeSentTo(email: string): Promise<string | null> {
  const response = await fetch(`${process.env.E2E_RESEND_STUB_URL}/__emails?to=${encodeURIComponent(email)}`);
  const emails = (await response.json()) as { subject: string; text: string }[];
  const last = emails.filter((item) => item.subject.startsWith("Seu código")).at(-1);
  return last ? (/\b(\d{6})\b/.exec(last.text)?.[1] ?? null) : null;
}

async function resetBuyerLimits() {
  await query("delete from public.rate_limit_counters where key like 'buyer:%'");
}

/** Sessão sintética direto no banco descartável (só o SHA-256 do segredo, como o servidor grava). */
async function seedSession(storeSlug: string, email: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await query(
    `insert into public.buyer_sessions (tenant_id, email, token_hash, expires_at)
     select id, $2, $3, now() + interval '1 day' from public.tenants where slug = $1`,
    [storeSlug, email, createHash("sha256").update(token).digest("hex")],
  );
  return token;
}

async function useSessionCookie(context: BrowserContext, storeSlug: string, token: string) {
  await context.addCookies([{ name: `vexo_buyer_session_${storeSlug}`, value: token, url: "http://127.0.0.1:3100" }]);
}

async function requestCode(page: Page, email: string) {
  await page.goto(`/loja/${slug}/meus-pedidos`);
  await page.getByTestId("buyer-email-input").fill(email);
  await page.getByRole("button", { name: "Receber código por e-mail" }).click();
  await expect(page.getByTestId("buyer-code-form")).toBeVisible();
}

test.describe("Meus pedidos do comprador", () => {
  test.beforeEach(resetBuyerLimits);

  test("pelo rodapé: e-mail, código, lista com o pedido e a página do pedido; sair", async ({ page }) => {
    const errors = watchErrors(page);
    const order = await placeOrder(page);
    await page.goto(`/loja/${slug}`);
    await page.getByTestId("footer-my-orders").click();
    await expect(page).toHaveURL(new RegExp(`/loja/${slug}/meus-pedidos$`));
    await page.getByTestId("buyer-email-input").fill(order.email.toUpperCase());
    await page.getByRole("button", { name: "Receber código por e-mail" }).click();
    await expect(page.getByTestId("buyer-code-form")).toBeVisible();
    await expect.poll(() => codeSentTo(order.email)).not.toBeNull();
    const code = (await codeSentTo(order.email))!;

    await page.getByTestId("buyer-code-input").fill(code === "000000" ? "111111" : "000000");
    await page.getByRole("button", { name: "Ver meus pedidos" }).click();
    await expect(page.getByTestId("buyer-access-error")).toHaveText(REJECTED);

    await page.getByTestId("buyer-code-input").fill(code);
    await page.getByRole("button", { name: "Ver meus pedidos" }).click();
    await expect(page.getByTestId("buyer-orders-list")).toBeVisible();
    const card = page.getByTestId("buyer-order").filter({ hasText: order.orderNumber });
    await expect(card).toHaveCount(1);
    await expect(card).not.toContainText("Rua");
    await card.click();
    await expect(page).toHaveURL(/\/pedido\/.*acesso=/);
    await expect(page.getByText(order.orderNumber).first()).toBeVisible();

    await page.goto(`/loja/${slug}/meus-pedidos`);
    await page.getByRole("button", { name: "Sair" }).click();
    await expect(page.getByTestId("buyer-email-form")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("e-mail sem pedido: a mesma tela e a mesma resposta, e nenhum e-mail sai", async ({ page }) => {
    const nobody = `ninguem-${unique()}@example.test`;
    await requestCode(page, nobody);
    await expect(page.getByTestId("buyer-code-form")).toContainText("Se houver pedidos com");
    await page.getByTestId("buyer-code-input").fill("123456");
    await page.getByRole("button", { name: "Ver meus pedidos" }).click();
    await expect(page.getByTestId("buyer-access-error")).toHaveText(REJECTED);
    expect(await codeSentTo(nobody)).toBeNull();
  });

  test("código pedido num navegador não vale em outro", async ({ page, browser }) => {
    const order = await placeOrder(page);
    await requestCode(page, order.email);
    await expect.poll(() => codeSentTo(order.email)).not.toBeNull();
    const code = (await codeSentTo(order.email))!;

    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await requestCode(otherPage, order.email);
    await expect.poll(async () => (await codeSentTo(order.email)) !== code).toBe(true);
    // O outro navegador usa o código do primeiro: não vale ali, e o primeiro continua valendo.
    await otherPage.getByTestId("buyer-code-input").fill(code);
    await otherPage.getByRole("button", { name: "Ver meus pedidos" }).click();
    await expect(otherPage.getByTestId("buyer-access-error")).toHaveText(REJECTED);
    await other.close();

    await page.getByTestId("buyer-code-input").fill(code);
    await page.getByRole("button", { name: "Ver meus pedidos" }).click();
    await expect(page.getByTestId("buyer-orders-list")).toBeVisible();
  });

  test("pedir outro código: espera de 60 s visível, aviso de código novo e usar outro e-mail", async ({ page }) => {
    await page.clock.install();
    const nobody = `espera-${unique()}@example.test`;
    await requestCode(page, nobody);
    const resend = page.getByTestId("buyer-resend");
    await expect(resend).toBeDisabled();
    await expect(resend).toHaveText(/Pedir um novo código em \d+ s/);
    // Um código errado não zera a espera.
    await page.getByTestId("buyer-code-input").fill("123456");
    await page.getByRole("button", { name: "Ver meus pedidos" }).click();
    await expect(page.getByTestId("buyer-access-error")).toHaveText(REJECTED);
    await expect(resend).toBeDisabled();

    // O campo do código vazio não impede pedir outro (formNoValidate).
    await page.clock.fastForward(61_000);
    await query("delete from public.rate_limit_counters where key like 'buyer:code:cooldown:%'");
    await expect(resend).toBeEnabled();
    await expect(resend).toHaveText("Pedir um novo código");
    await resend.click();
    await expect(page.getByTestId("buyer-access-notice")).toContainText("Pedimos um novo código");
    await expect(resend).toBeDisabled();

    await page.getByTestId("buyer-change-email").click();
    await expect(page.getByTestId("buyer-email-form")).toBeVisible();
    await expect(page.getByTestId("buyer-email-input")).toHaveValue(nobody);
  });

  test("sessão: lista vazia, página além da última, outra loja e sessão encerrada", async ({ page, context }) => {
    const email = `sem-pedido-${unique()}@example.test`;
    const token = await seedSession(slug, email);
    await useSessionCookie(context, slug, token);

    await page.goto(`/loja/${slug}/meus-pedidos?pagina=99`);
    await expect(page).toHaveURL(new RegExp(`/loja/${slug}/meus-pedidos$`));
    const empty = page.getByTestId("buyer-orders-empty");
    await expect(empty).toContainText("Nenhum pedido com este e-mail nesta loja.");
    await expect(empty).toContainText("outro e-mail");
    await expect(page.getByTestId("buyer-orders-store")).toHaveAttribute("href", `/loja/${slug}`);

    // O mesmo segredo, no cookie de outra loja: não abre nada lá.
    await useSessionCookie(context, otherSlug, token);
    await page.goto(`/loja/${otherSlug}/meus-pedidos`);
    await expect(page.getByTestId("buyer-email-form")).toBeVisible();

    // Encerrada no banco (como "Sair" em outro aparelho): o cookie antigo não vale mais.
    await query("update public.buyer_sessions set revoked_at = now() where token_hash = $1", [createHash("sha256").update(token).digest("hex")]);
    await page.goto(`/loja/${slug}/meus-pedidos`);
    await expect(page.getByTestId("buyer-email-form")).toBeVisible();
  });

  test("lista vazia: usar outro e-mail volta ao passo do e-mail; ver a loja leva à loja", async ({ page, context }) => {
    await useSessionCookie(context, slug, await seedSession(slug, `vazio-${unique()}@example.test`));
    await page.goto(`/loja/${slug}/meus-pedidos`);
    await page.getByTestId("buyer-orders-other-email").click();
    await expect(page.getByTestId("buyer-email-form")).toBeVisible();
    await expect(page.getByTestId("buyer-email-form")).toContainText("Digite o e-mail que você usou na compra");

    await useSessionCookie(context, slug, await seedSession(slug, `vazio-${unique()}@example.test`));
    await page.goto(`/loja/${slug}/meus-pedidos`);
    await page.getByTestId("buyer-orders-store").click();
    await expect(page).toHaveURL(new RegExp(`/loja/${slug}$`));
  });

  test("falha da lista: aviso com tentar de novo, que carrega quando o banco volta", async ({ page, context }) => {
    await useSessionCookie(context, slug, await seedSession(slug, `falha-${unique()}@example.test`));
    // Banco descartável, um teste por vez (workers: 1): tira por um instante a permissão da função da lista.
    await query("revoke execute on function public.buyer_orders_page(uuid, text, integer, integer) from service_role");
    try {
      await page.goto(`/loja/${slug}/meus-pedidos?pagina=2`);
      await expect(page.getByTestId("buyer-orders-error")).toContainText("Não deu para carregar seus pedidos agora");
      await expect(page.getByTestId("buyer-orders-retry")).toHaveAttribute("href", `/loja/${slug}/meus-pedidos?pagina=2`);
    } finally {
      await query("grant execute on function public.buyer_orders_page(uuid, text, integer, integer) to service_role");
    }
    await page.getByTestId("buyer-orders-retry").click();
    await expect(page.getByTestId("buyer-orders-empty")).toBeVisible();
  });

  test("passo do código: sem a frase do passo do e-mail; um campo só, números grandes e centralizados", async ({ page }) => {
    await requestCode(page, `campo-${unique()}@example.test`);
    const form = page.getByTestId("buyer-code-form");
    await expect(form).not.toContainText("Digite o e-mail que você usou na compra");
    await expect(page.locator("main")).not.toContainText("Digite o e-mail que você usou na compra");
    const input = page.getByTestId("buyer-code-input");
    await expect(form.locator("input[name=code]")).toHaveCount(1);
    await expect(input).toHaveAttribute("autocomplete", "one-time-code");
    const style = await input.evaluate((element) => {
      const css = getComputedStyle(element);
      return { align: css.textAlign, size: parseFloat(css.fontSize) };
    });
    expect(style.align).toBe("center");
    expect(style.size).toBeGreaterThanOrEqual(24);
  });

  test("link do rodapé com pelo menos 44 px de altura", async ({ page }) => {
    await page.goto(`/loja/${slug}`);
    const box = await page.getByTestId("footer-my-orders").boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  });
});
