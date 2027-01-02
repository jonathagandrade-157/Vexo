/**
 * JON-222 visual 5, parte D, Pedidos em 1280: "Ver detalhe" à vista sem
 * rolar a tabela, em fonte de texto (não monoespaçada), e selos de status
 * e origem com contraste >= 4,5:1 no claro e no escuro. Também a tela da
 * loja suspensa, sem mandar falar com um suporte que não existe.
 */
import { expect, test, type Page } from "@playwright/test";

import { login, query, settleColorTransitions, tenantId, unique } from "./local-commerce";

test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

/**
 * Só no laboratório: no lab não há administrador da plataforma, e o gatilho de tenants só deixa ele mudar o status.
 * O gatilho NÃO é desligado na tabela (isso é DDL global, visto por qualquer outro teste). Dentro de UMA transação,
 * a pessoa dona desta loja vira administradora da plataforma, muda o status e deixa de ser: nada disso é visível fora
 * da transação, e o gatilho continua ligado e intacto para todo mundo.
 */
async function setTenantStatus(tenant: string, status: "active" | "suspended") {
  if (!/^[0-9a-f-]{36}$/.test(tenant)) throw new Error("tenant id inválido");
  await query(
    `do $$
    declare v_admin uuid;
    begin
      select user_id into v_admin from public.tenant_members where tenant_id = '${tenant}' and status = 'active' order by created_at limit 1;
      insert into public.platform_admins (user_id, role) values (v_admin, 'MASTER');
      perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
      update public.tenants set status = '${status}' where id = '${tenant}';
      delete from public.platform_admins where user_id = v_admin;
    end $$`,
  );
}

const STATUSES = ["PENDING", "PAID", "PREPARING", "SHIPPED", "DELIVERED", "CANCELLED"] as const;

async function seedOrders(tag: string) {
  const tid = await tenantId();
  const address = { zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };
  for (const [index, status] of STATUSES.entries()) {
    const source = index % 2 === 0 ? "vexo_checkout" : "whatsapp";
    const id = (await query(
      `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total, order_source)
       values ($1, $2, $3, $4, '11912345678', $5, 120, 120, $6) returning id`,
      [tid, `PED-${tag}-${index}`, `Cliente sintético com nome bem comprido ${tag}`, `${tag}-${index}@example.test`, address, source],
    )).rows[0].id as string;
    if (status !== "PENDING") await query("update public.orders set status = $2 where id = $1", [id, status]);
  }
}

/** Contraste WCAG do texto contra o fundo efetivo (compõe fundos com transparência até achar um opaco). */
async function badgeContrasts(page: Page) {
  return page.getByRole("main").locator("[data-testid=orders-table-scroll] [data-badge]").evaluateAll((badges) => {
    const parse = (value: string) => {
      const match = value.match(/rgba?\(([^)]+)\)/);
      if (!match?.[1]) return [0, 0, 0, 0];
      const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const over = (top: number[], bottom: number[]) => {
      const alpha = top[3] ?? 1;
      return [0, 1, 2].map((i) => (top[i] ?? 0) * alpha + (bottom[i] ?? 0) * (1 - alpha)).concat(1);
    };
    const background = (element: Element | null): number[] => {
      if (!element) return [255, 255, 255, 1];
      const color = parse(getComputedStyle(element).backgroundColor);
      if ((color[3] ?? 0) >= 1) return color;
      return over(color, background(element.parentElement));
    };
    const luminance = (rgb: number[]) => {
      const [r = 0, g = 0, b = 0] = rgb.slice(0, 3).map((channel) => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return badges.map((badge) => {
      const fg = parse(getComputedStyle(badge).color);
      const bg = background(badge);
      const text = over(fg, bg);
      const [l1 = 0, l2 = 0] = [luminance(text), luminance(bg)].sort((a, b) => b - a);
      return { label: (badge.textContent ?? "").trim(), ratio: Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100 };
    });
  });
}

test.describe("Pedidos em 1280", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const scheme of ["light", "dark"] as const) {
    test(`"Ver detalhe" à vista e em fonte de texto; selos >= 4,5:1 (${scheme})`, async ({ page }) => {
      const tag = ("T" + unique()).toUpperCase();
      await seedOrders(tag);
      await page.emulateMedia({ colorScheme: scheme });
      await login(page);
      await page.evaluate((theme) => document.documentElement.setAttribute("data-theme", theme), scheme);
      await page.goto(`/painel/pedidos?canal=site&q=${encodeURIComponent(tag)}`);
      await page.evaluate((theme) => document.documentElement.setAttribute("data-theme", theme), scheme);

      // Dentro do <main>: no streaming o Next/React manda o conteúdo da página numa cópia oculta (<div hidden id="S:n">) no fim do <body> e a move para o lugar; por um instante o mesmo testid existe duas vezes e o strict mode falha (JON-256).
      const scroll = page.getByRole("main").getByTestId("orders-table-scroll");
      await expect(scroll).toBeVisible();
      const links = scroll.getByTestId("order-row-detail");
      await expect(links).toHaveCount(STATUSES.length);
      const box = (await scroll.boundingBox())!;
      for (const link of await links.all()) {
        const rect = (await link.boundingBox())!;
        expect(rect.x, "Ver detalhe começa dentro da caixa").toBeGreaterThanOrEqual(box.x);
        expect(rect.x + rect.width, "Ver detalhe termina dentro da caixa, sem rolar").toBeLessThanOrEqual(box.x + box.width + 0.5);
      }
      // Em 1280 a tabela cabe: nada rola por baixo da coluna Ações fixa (nenhum selo coberto).
      expect(await scroll.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
      const actionLeft = (await links.first().boundingBox())!.x;
      for (const badge of await scroll.locator("[data-badge]").all()) {
        const rect = (await badge.boundingBox())!;
        expect(rect.x + rect.width, "selo inteiro antes da coluna Ações").toBeLessThanOrEqual(actionLeft);
      }
      const font = await links.first().evaluate((element) => getComputedStyle(element).fontFamily);
      expect(font).toMatch(/Geist/i);
      expect(font).not.toMatch(/mono/i);

      await settleColorTransitions(page);
      const results = await badgeContrasts(page);
      expect(new Set(results.map((r) => r.label)).size, "todos os status e as duas origens apareceram").toBeGreaterThanOrEqual(STATUSES.length + 2);
      for (const result of results) expect(result.ratio, `${result.label} (${scheme})`).toBeGreaterThanOrEqual(4.5);
    });
  }
});

test("loja suspensa: diz o que acontece, sem mandar falar com suporte sem canal", async ({ browser }) => {
  const tid = await tenantId();
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page);
  try {
    await setTenantStatus(tid, "suspended");
    await page.goto("/painel");
    const screen = page.getByTestId("blocked-store");
    await expect(screen.getByRole("heading", { name: "Esta loja está suspensa" })).toBeVisible();
    await expect(screen).toContainText("os clientes não conseguem abrir a loja nem fazer pedidos");
    await expect(screen).toContainText("continuam guardados");
    await expect(screen).not.toContainText(/suporte/i);
    await expect(page.getByTestId("blocked-store-contact")).toHaveCount(0);
  } finally {
    await setTenantStatus(tid, "active");
    await context.close();
  }
});
