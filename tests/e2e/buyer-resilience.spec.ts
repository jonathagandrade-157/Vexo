import { expect, test } from "@playwright/test";
import { actionRequest, addBuyerProduct, fillCheckout, hydrated, lockCheckoutCarts, login, otherSlug, query, replayAction, resetCheckoutRateLimit, seedBuyerProduct, slug, unique, visual, watchErrors } from "./local-commerce";

test.describe("carrinho após adicionar produto", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  for (const audience of ["visitante", "lojista autenticado"] as const) {
    test("mantém o item no carrinho do " + audience + " após navegação e reload", async ({ page }, info) => {
      const errors = watchErrors(page);
      if (audience === "lojista autenticado") await login(page);
      await page.goto("/loja/" + slug + "/produto/principal");
      const add = page.getByRole("button", { name: /adicionar ao carrinho/i });
      await hydrated(add); // antes da hidratação o botão envia o formulário pelo navegador e pula o aviso
      await add.click();
      await expect(page.getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
      const cookie = (await page.context().cookies()).find(value => value.name === "vexo_cart_" + slug);
      expect(cookie?.httpOnly).toBe(true); expect(cookie?.sameSite).toBe("Lax");
      const cartId = cookie!.value.split(".")[1]!;
      const persisted = await query("select ci.quantity,p.name from public.cart_items ci join public.products p on p.id=ci.product_id where ci.cart_id=$1", [cartId]);
      expect(persisted.rows).toEqual([{ quantity: 1, name: "Produto E2E principal" }]);
      await page.locator('header a[href="/loja/' + slug + '/carrinho"]').click();
      await expect(page).toHaveURL("/loja/"+slug+"/carrinho");
      await expect(page.getByRole("heading",{name:"Seu carrinho",exact:true})).toBeVisible();
      await expect(page.getByText("Produto E2E principal", { exact: true })).toBeVisible();
      await expect(page.getByText(/R\$\s*100,00/).first()).toBeVisible();
      await page.reload();
      await expect(page.getByText("Produto E2E principal", { exact: true })).toBeVisible();
      const updateResponse=page.waitForResponse(response=>response.request().method()==="POST" && new URL(response.url()).pathname==="/loja/"+slug+"/carrinho",{timeout:15000});
      await page.getByRole("button", { name: "Aumentar quantidade", exact: true }).click();
      const submitted=await updateResponse;
      console.log("VEXO_CART_UPDATE:"+JSON.stringify({status:submitted.status(),rows:(await query("select quantity from public.cart_items where cart_id=$1",[cartId])).rows}));

      await expect(page.getByText(/R\$\s*200,00/).first()).toBeVisible();
      await page.reload();
      expect((await query("select quantity from public.cart_items where cart_id=$1", [cartId])).rows).toEqual([{ quantity: 2 }]);
      await visual(page, info, "carrinho-" + (audience === "visitante" ? "visitante" : "autenticado"));
      expect(errors).toEqual([]);
    });
  }
});

test.describe("checkout e estoque isolados", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test.beforeEach(async () => { await resetCheckoutRateLimit(); });
  test("mantém variante, promoção, quantidade e snapshot até pedido e confirmação", async ({ page, browser }, info) => {
    const errors = watchErrors(page); const item = await seedBuyerProduct(5, true);
    await addBuyerProduct(page, item.productSlug, true);
    await page.goto("/loja/" + slug + "/carrinho");
    await page.getByRole("button", { name: "Aumentar quantidade", exact: true }).click();
    await expect(page.getByText(/R\$\s*180,00/).first()).toBeVisible();
    await page.reload();
    await expect(page.getByText("Preto", { exact: true })).toBeVisible();
    await expect(page.getByText(/R\$\s*180,00/).first()).toBeVisible();
    const email = await fillCheckout(page);
    await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
    const id = new URL(page.url()).pathname.split("/").at(-1)!;
    const snapshot = (await query("select o.total,oi.quantity,oi.unit_price,oi.variant_id,oi.variant_label from public.orders o join public.order_items oi on oi.order_id=o.id where o.id=$1",[id])).rows[0];
    expect(snapshot).toMatchObject({ total: "180.00", quantity: 2, unit_price: "90.00", variant_id: item.variantId, variant_label: "Preto" });
    expect((await query("select stock_quantity from public.product_inventory where product_id=$1",[item.productId])).rows[0].stock_quantity).toBe(3);
    await query("update public.product_variants set price=200,promotional_price=null where id=$1",[item.variantId]);
    await page.reload(); await expect(page.getByText(/R\$\s*180,00/).first()).toBeVisible();
    await visual(page, info, "pedido-variante");
    // Prova de posse: o link legítimo carrega o token assinado; o UUID sozinho não é credencial.
    const access = new URL(page.url()).searchParams.get("acesso");
    expect(access).toMatch(/^[0-9a-z]+\.[A-Za-z0-9_-]{43}$/);
    const stranger = await browser.newContext({ baseURL: "http://127.0.0.1:3100" });
    const expectHidden = async (target: import("@playwright/test").Page, path: string) => {
      await target.goto(path);
      await expect(target.getByRole("heading",{name:"Pedido não encontrado",exact:true})).toBeVisible();
      await expect(target.getByText(item.name,{exact:true})).toHaveCount(0);
      expect(await target.locator("body").innerText()).not.toContain(email);
    };
    try {
      const other = await stranger.newPage();
      await expectHidden(other, "/loja/"+slug+"/pedido/"+id);
      const tampered = access!.slice(0, -1) + (access!.endsWith("A") ? "B" : "A");
      await expectHidden(other, "/loja/"+slug+"/pedido/"+id+"?acesso="+encodeURIComponent(tampered));
      const [expiry, signature] = access!.split(".");
      await expectHidden(other, "/loja/"+slug+"/pedido/"+id+"?acesso="+encodeURIComponent((parseInt(expiry!,36)+86400).toString(36)+"."+signature));
      // Troca de loja: mesmo pedido e mesma prova válida sob outro slug.
      await expectHidden(other, "/loja/"+otherSlug+"/pedido/"+id+"?acesso="+encodeURIComponent(access!));
      const cookie=(await page.context().cookies()).find(value=>value.name==="vexo_cart_"+slug)!;
      await stranger.addCookies([{...cookie,name:"vexo_cart_"+otherSlug,path:"/loja/"+otherSlug}]);
      await expectHidden(other, "/loja/"+otherSlug+"/pedido/"+id);
      // Quem recebe o link completo (ex.: o próprio comprador em outro aparelho) abre a confirmação.
      await other.goto("/loja/"+slug+"/pedido/"+id+"?acesso="+encodeURIComponent(access!));
      await expect(other.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
    } finally { await stranger.close(); }
    // O comprador abre um novo carrinho e volta ao recibo antigo: continua acessível.
    const confirmationUrl = page.url();
    await addBuyerProduct(page, item.productSlug, true);
    await page.goto(confirmationUrl);
    await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
    await expect(page.getByText(/R\$\s*180,00/).first()).toBeVisible();
    expect(errors).toEqual([]);
  });
  test("recalcula preço alterado antes do checkout e rejeita indisponibilidade posterior", async ({ page }) => {
    const errors = watchErrors(page); const item = await seedBuyerProduct(3, true);
    await addBuyerProduct(page, item.productSlug, true);
    await query("update public.product_variants set promotional_price=75 where id=$1",[item.variantId]);
    await page.goto("/loja/"+slug+"/carrinho");
    await expect(page.getByText(/R\$\s*75,00/).first()).toBeVisible();
    await fillCheckout(page);
    await query("update public.product_variants set is_active=false where id=$1",[item.variantId]);
    await page.getByRole("button",{name:"Continuar no WhatsApp",exact:true}).click();
    await expect(page.locator("form").getByRole("alert").first()).toBeVisible();
    expect((await query("select count(*)::int as total from public.order_items where product_id=$1",[item.productId])).rows[0].total).toBe(0);
    expect((await query("select stock_quantity from public.product_inventory where product_id=$1",[item.productId])).rows[0].stock_quantity).toBe(3);
    expect(errors).toEqual([]);
  });
  test("última unidade concorrida cria um pedido sem estoque negativo", async ({ page, browser }, info) => {
    const item=await seedBuyerProduct(1);
    const second=await browser.newContext({baseURL:"http://127.0.0.1:3100"}); const other=await second.newPage();
    const errors=[watchErrors(page),watchErrors(other)];
    try {
      await Promise.all([addBuyerProduct(page,item.productSlug),addBuyerProduct(other,item.productSlug)]);
      await Promise.all([fillCheckout(page),fillCheckout(other)]);
      const carts=await Promise.all([page,other].map(async p=>(await p.context().cookies()).find(c=>c.name==="vexo_cart_"+slug)!.value.split(".")[1]!));
      const lock=await lockCheckoutCarts(carts);
      const submits=[page,other].map(p=>p.getByRole("button",{name:"Continuar no WhatsApp",exact:true}).click());
      try {
        // Both requests must actually wait on the controlled DB lock.
        await expect.poll(async()=>Number((await query("select count(*)::int as total from pg_stat_activity where $1=any(pg_blocking_pids(pid))",[lock.pid])).rows[0].total),{timeout:20000}).toBeGreaterThanOrEqual(2);
      } finally { await lock.release(); }
      await Promise.all(submits);
      await expect.poll(async()=>(await query("select count(*)::int as total from public.order_items where product_id=$1",[item.productId])).rows[0].total).toBe(1);
      const winner=[page,other].find(p=>p.url().includes("/pedido/"));
      if(!winner) {
        await expect.poll(()=>[page,other].some(p=>p.url().includes("/pedido/"))).toBe(true);
      }
      const loser=[page,other].find(p=>!p.url().includes("/pedido/"))!;
      const loserAlert = loser.locator("form").getByRole("alert").first();
      await expect(loserAlert).toContainText(/estoque|disponível/i);
      // A recusa precisa ser por estoque, nunca pelo limitador de tentativas.
      await expect(loserAlert).not.toContainText(/muitas tentativas/i);
      expect((await query("select stock_quantity from public.product_inventory where product_id=$1",[item.productId])).rows[0].stock_quantity).toBe(0);
      await loser.locator("form").getByRole("alert").first().scrollIntoViewIfNeeded();
      await visual(loser,info,"ultima-unidade-negada");
      expect(errors.flat()).toEqual([]);
    } finally { await second.close(); }
  });
  test("duplo envio e repetição da requisição mantêm pedido e baixa únicos", async ({page}) => {
    const errors=watchErrors(page); const item=await seedBuyerProduct(3);
    await addBuyerProduct(page,item.productSlug); await fillCheckout(page);
    const captured=actionRequest(page);
    await page.getByRole("button",{name:"Continuar no WhatsApp",exact:true}).dblclick();
    const request=await captured;
    await expect(page.getByRole("heading",{name:"Pedido criado com sucesso!"})).toBeVisible();
    const orderId=new URL(page.url()).pathname.split("/").at(-1)!;
    const responses=await Promise.all([replayAction(page,request),replayAction(page,request)]);
    expect(responses.map(response=>response.status()).every(status=>status<500)).toBe(true);
    expect((await query("select count(*)::int as total from public.order_items where product_id=$1",[item.productId])).rows[0].total).toBe(1);
    expect((await query("select stock_quantity from public.product_inventory where product_id=$1",[item.productId])).rows[0].stock_quantity).toBe(2);
    await page.reload(); expect(new URL(page.url()).pathname.endsWith(orderId)).toBe(true);
    expect(errors).toEqual([]);
  });
});

test("controles do carrinho funcionam por formulário sem JavaScript",async({page,browser},info)=>{
  test.skip(process.env.E2E_ISOLATED_SUPABASE!=="1","Only disposable loopback services.");
  const item=await seedBuyerProduct(3);
  await addBuyerProduct(page,item.productSlug);
  const context=await browser.newContext({baseURL:"http://127.0.0.1:3100",javaScriptEnabled:false,viewport:info.project.use.viewport});
  try {
    await context.addCookies(await page.context().cookies());
    const plain=await context.newPage();
    await plain.goto("/loja/"+slug+"/carrinho");
    await expect(plain.getByText(item.name,{exact:true})).toBeVisible();
    const update=plain.waitForResponse(response=>response.request().method()==="POST");
    await plain.getByRole("button",{name:"Aumentar quantidade",exact:true}).click({noWaitAfter:true});
    const response=await update;
    console.log("VEXO_NATIVE_CART:"+JSON.stringify({status:response.status(),type:response.headers()["content-type"]}));
    await plain.waitForLoadState("domcontentloaded");
    await expect(plain.getByText(/R\$\s*240,00/).first()).toBeVisible();
    await plain.reload();
    await expect(plain.getByText(/R\$\s*240,00/).first()).toBeVisible();
    await plain.getByRole("button",{name:"Remover",exact:true}).click({noWaitAfter:true});
    await expect(plain.getByRole("heading",{name:/carrinho está vazio/i})).toBeVisible();
  } catch(error) {
    const plain=context.pages()[0];
    if(plain) {
      const body=await plain.locator("body").innerText({timeout:1500}).catch(()=>"[document still navigating]");
      console.log("VEXO_NATIVE_FAILURE:"+JSON.stringify({cause:String(error),path:new URL(plain.url()).pathname,body:body.slice(0,3000)}));
      if(body!=="[document still navigating]") await visual(plain,info,"falha-carrinho-sem-js");
    }
    throw error;
  } finally { await context.close(); }
});

test("sem JavaScript: adiciona item com quantidade e mantém após navegar e recarregar",async({browser},info)=>{
  test.skip(process.env.E2E_ISOLATED_SUPABASE!=="1","Only disposable loopback services.");
  const item=await seedBuyerProduct(5);
  const context=await browser.newContext({baseURL:"http://127.0.0.1:3100",javaScriptEnabled:false,viewport:info.project.use.viewport});
  try {
    const plain=await context.newPage(); const errors=watchErrors(plain);
    await plain.goto("/loja/"+slug+"/produto/"+item.productSlug);
    await plain.getByLabel("Quantidade",{exact:true}).fill("3");
    const posted=plain.waitForResponse(response=>response.request().method()==="POST");
    await plain.getByRole("button",{name:/adicionar ao carrinho/i}).click({noWaitAfter:true});
    const response=await posted;
    // Envio nativo termina em 303 para o carrinho (nunca fica pendurado na página do produto).
    expect(response.status()).toBe(303);
    await expect(plain).toHaveURL("/loja/"+slug+"/carrinho");
    const cookie=(await context.cookies()).find(value=>value.name==="vexo_cart_"+slug);
    expect(cookie?.httpOnly).toBe(true);
    const cartId=cookie!.value.split(".")[1]!;
    expect((await query("select product_id,variant_id,quantity from public.cart_items where cart_id=$1",[cartId])).rows).toEqual([{product_id:item.productId,variant_id:null,quantity:3}]);
    await expect(plain.getByText(item.name,{exact:true})).toBeVisible();
    await expect(plain.getByText(/R\$\s*360,00/).first()).toBeVisible();
    await plain.goto("/loja/"+slug);
    await plain.locator('header a[href="/loja/'+slug+'/carrinho"]').click();
    await expect(plain).toHaveURL("/loja/"+slug+"/carrinho");
    await expect(plain.getByText(item.name,{exact:true})).toBeVisible();
    await plain.reload();
    await expect(plain.getByText(item.name,{exact:true})).toBeVisible();
    await expect(plain.getByText(/R\$\s*360,00/).first()).toBeVisible();
    expect((await query("select quantity from public.cart_items where cart_id=$1",[cartId])).rows).toEqual([{quantity:3}]);
    await visual(plain,info,"carrinho-sem-js");
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

test("resposta perdida depois de o servidor gravar o pedido: reenvio abre o mesmo pedido com uma baixa",async({page},info)=>{
  test.skip(process.env.E2E_ISOLATED_SUPABASE!=="1","Only disposable loopback services.");
  await resetCheckoutRateLimit();
  const item=await seedBuyerProduct(3);
  await addBuyerProduct(page,item.productSlug); await fillCheckout(page);
  const cartId=(await page.context().cookies()).find(value=>value.name==="vexo_cart_"+slug)!.value.split(".")[1]!;
  let dropped=0;
  await page.route("**/loja/"+slug+"/checkout",async route=>{
    if(route.request().method()!=="POST"||dropped>0) return route.fallback();
    dropped++;
    // O servidor processa de verdade; só a resposta nunca chega ao navegador.
    const delivered=await route.fetch({maxRedirects:0});
    console.log("VEXO_LOST_RESPONSE:"+JSON.stringify({status:delivered.status(),redirect:delivered.headers()["x-action-redirect"]??null}));
    await route.abort("connectionreset");
  });
  await page.getByRole("button",{name:"Continuar no WhatsApp",exact:true}).click();
  await expect.poll(async()=>(await query("select checkout_order_id from public.carts where id=$1",[cartId])).rows[0].checkout_order_id,{timeout:15000}).not.toBeNull();
  const orderId=(await query("select checkout_order_id from public.carts where id=$1",[cartId])).rows[0].checkout_order_id as string;
  expect((await query("select stock_quantity from public.product_inventory where product_id=$1",[item.productId])).rows[0].stock_quantity).toBe(2);
  // O comprador fica no formulário, com aviso em linha e os dados preservados.
  const alert=page.locator("form").getByRole("alert").filter({hasText:/não recebemos a resposta da loja/i});
  await expect(alert).toBeVisible();
  await expect(page.getByRole("heading",{name:/tivemos um problema/i})).toHaveCount(0);
  await expect(page.getByLabel("Nome completo",{exact:true})).not.toHaveValue("");
  await expect(page.getByLabel("Endereço",{exact:true})).toHaveValue("Rua Sintética");
  await alert.scrollIntoViewIfNeeded();
  await visual(page,info,"checkout-resposta-perdida");
  await page.getByRole("button",{name:"Continuar no WhatsApp",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Pedido criado com sucesso!"})).toBeVisible();
  expect(new URL(page.url()).pathname.endsWith("/pedido/"+orderId)).toBe(true);
  expect(dropped).toBe(1);
  expect((await query("select count(*)::int as total from public.order_items where product_id=$1",[item.productId])).rows[0].total).toBe(1);
  expect((await query("select count(*)::int as total from public.orders o join public.order_items oi on oi.order_id=o.id where oi.product_id=$1",[item.productId])).rows[0].total).toBe(1);
  expect((await query("select stock_quantity from public.product_inventory where product_id=$1",[item.productId])).rows[0].stock_quantity).toBe(2);
});

test.afterEach(async({page},info)=>{
  if(info.status!==info.expectedStatus && info.project.name==="mobile-360") {
    const credentials=(await page.context().cookies()).find(value=>value.name==="vexo_cart_"+slug);
    if(credentials) console.log("VEXO_CART_FAILURE:"+JSON.stringify((await query("select ci.quantity,p.price,p.promotional_price from public.cart_items ci join public.products p on p.id=ci.product_id where ci.cart_id=$1",[credentials.value.split(".")[1]])).rows));
    await visual(page,info,"falha-comprador");
    console.log("VEXO_FAILED_PAGE:"+(await page.locator("body").innerText()).slice(0,4000));
  }
});
