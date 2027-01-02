import { expect, test } from "@playwright/test";

import { login, query, tenantId, unique, watchErrors } from "./local-commerce";

/**
 * JON-262 — a tela de canais diz a verdade sobre o envio de saldo, por estado, contra o Supabase local
 * descartável. A conexão é criada pela mesma função que o OAuth usa (sales_channel_connect); nada é lido nem
 * escrito em marketplace.
 *
 * O envio só acontece com a chave `SALES_CHANNEL_STOCK_PUBLISH=enabled` no servidor E a opção ligada na conexão.
 * Os estados esperados dependem da chave do servidor deste teste.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const serverEnabled = process.env.SALES_CHANNEL_STOCK_PUBLISH === "enabled";

test("canais: o que a conexão lê, o que é enviado e o estado real do envio de saldo", async ({ page }, info) => {
  test.setTimeout(120000);
  const errors = watchErrors(page);
  const tid = await tenantId();
  await query("update public.sales_channel_connections set status='disconnected' where tenant_id=$1 and channel='mercadolivre' and status<>'disconnected'", [tid]);
  // O teste descreve a Shopee NÃO conectada. Outro spec da mesma loja (merchant-channel-shopee) deixa uma conexão ativa, então o
  // estado de partida é garantido aqui e devolvido no fim, como o spec já faz com o Mercado Livre.
  const shopeeBefore = (
    await query("select id, status from public.sales_channel_connections where tenant_id=$1 and channel='shopee' and status<>'disconnected'", [tid])
  ).rows as Array<{ id: string; status: string }>;
  await query("update public.sales_channel_connections set status='disconnected' where tenant_id=$1 and channel='shopee' and status<>'disconnected'", [tid]);
  const id = (
    await query(
      "select public.sales_channel_connect($1,'mercadolivre',$2,'LOJA_E2E','MLB','access-local','refresh-local',now()+interval '6 hours',now()+interval '180 days') as id",
      [tid, "E2E-COPY-" + unique()],
    )
  ).rows[0].id as string;

  const shot = async (name: string) => {
    if (process.env.SHOTS_OUT) await page.screenshot({ path: `${process.env.SHOTS_OUT}/${name}-${info.project.name}.png`, fullPage: true });
  };

  try {
    await login(page);
    await page.goto("/painel/canais");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "Canais de venda", level: 1 })).toBeVisible();

    // Cabeçalho: sem a promessa antiga.
    await expect(main).toContainText("lê pedidos e anúncios");
    await expect(main).toContainText("fica desligado até você ligar");
    await expect(main).not.toContainText("nada é enviado");

    // Canal não conectado: diz o que a conexão lê e o que fazer.
    // O cartão do canal, não qualquer elemento com data-channel: o painel de sincronização de estoque (stock-sync-state)
    // também leva data-channel e passa a existir depois que outro spec conecta o canal.
    const shopee = main.locator('[data-testid="sales-channel-card"][data-channel="shopee"]');
    // Neste ambiente o aplicativo da Shopee pode não estar configurado: então o cartão diz isso, sem prometer conexão.
    if (await shopee.getByText("O aplicativo da Shopee ainda não foi configurado").count()) {
      await expect(shopee).toContainText("Indisponível neste ambiente");
    } else {
      await expect(shopee).toContainText("A conexão lê pedidos e anúncios");
      await expect(shopee).toContainText("vincule cada anúncio a um produto");
      await expect(shopee).toContainText("começa desligado");
    }
    await expect(shopee).not.toContainText("nada é enviado");
    await expect(shopee).not.toContainText("só lê");

    // Conectado, opção de envio desligada.
    const card = main.locator('[data-testid="sales-channel-card"][data-channel="mercadolivre"]');
    const state = card.getByTestId("channel-stock-send");
    await expect(state).toBeVisible();
    await expect(state).toHaveAttribute("data-state", serverEnabled ? "off" : "unavailable");
    await expect(state).toContainText("o saldo da sua loja não é enviado");
    await shot("canais-envio-desligado");

    // Opção ligada na conexão.
    await query("update public.sales_channel_connections set stock_publish_enabled = true where id = $1", [id]);
    await page.reload();
    const on = page.getByRole("main").locator('[data-testid="sales-channel-card"][data-channel="mercadolivre"]').getByTestId("channel-stock-send");
    await expect(on).toHaveAttribute("data-state", serverEnabled ? "on" : "on_unavailable");
    if (serverEnabled) await expect(on).toContainText("o painel atualiza a quantidade dos anúncios vinculados");
    else await expect(on).toContainText("por enquanto o saldo da sua loja não é enviado");
    await shot("canais-envio-ligado");

    // Sem rolagem lateral.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  } finally {
    await query("update public.sales_channel_connections set status='disconnected', stock_publish_enabled=false where id=$1", [id]);
    for (const row of shopeeBefore) await query("update public.sales_channel_connections set status=$2 where id=$1", [row.id, row.status]);
  }
});
