import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import pg from "pg";
import { randomBytes } from "node:crypto";

export const slug = process.env.E2E_STOREFRONT_SLUG!;
export const otherSlug = process.env.E2E_OTHER_STOREFRONT_SLUG!;
export const unique = () => randomBytes(6).toString("hex");

/**
 * Espera o React assumir o elemento (hidratação). Antes disso, o HTML veio do servidor mas nenhum
 * evento é tratado: o formulário envia como HTML puro e qualquer mudança feita direto no DOM pode ser
 * descartada quando o React reconstrói a árvore. O React marca cada elemento que assume com uma
 * propriedade `__reactProps$…`; é esse o sinal, nunca uma pausa de tempo.
 */
export async function hydrated(target: Locator) {
  await expect
    .poll(() => target.evaluate((element) => Object.keys(element).some((key) => key.startsWith("__reactProps$"))), {
      message: "o React ainda não assumiu o elemento",
    })
    .toBe(true);
}

export async function query(sql: string, values: unknown[] = [], actorId?: string) {
  if (process.env.E2E_ISOLATED_SUPABASE !== "1" || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error("Only disposable loopback SQL is permitted.");
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("begin");
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(actorId ? { sub: actorId, role: "authenticated" } : { role: "service_role" })]);
    if (actorId) await db.query("set local role authenticated");
    const result = await db.query(sql, values);
    await db.query("commit");
    return result;
  } catch (error) { await db.query("rollback"); throw error; }
  finally { await db.end(); }
}
/**
 * O limitador de checkout (5/60 s por IP+loja) é real no laboratório, mas
 * todos os cenários saem do mesmo 127.0.0.1: checkouts de testes anteriores
 * (duplo clique, replays) podiam esgotar a janela do teste seguinte. Cada
 * cenário de checkout começa com a janela zerada no banco descartável; o
 * limitador em si continua ativo e coberto pelos testes unitários.
 * O mesmo vale para a cotação de frete (10/60 s por IP+loja): cada
 * formulário de checkout cota o CEP, e os cenários dos três perfis somavam
 * mais de 10 cotações por minuto, terminando em 429 no teste seguinte.
 */
export async function resetCheckoutRateLimit() {
  await query("delete from public.rate_limit_counters where key like 'checkout:%' or key like 'shipping-quote:%'");
}
export async function login(page: Page, email = process.env.E2E_OWNER_EMAIL!) {
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(process.env.E2E_OWNER_PASSWORD!);
  await page.getByRole("button", { name: "Entrar na Only Seller", exact: true }).click();
  await expect(page).toHaveURL(/\/painel$/);
}
export async function imageFile(page: Page, format: "png" | "jpeg" | "webp" = "png", color = "#663399") {
  const base64 = await page.evaluate(({ format, color }) => {
    const canvas = document.createElement("canvas"); canvas.width = 32; canvas.height = 32;
    const context = canvas.getContext("2d")!; context.fillStyle = color; context.fillRect(0, 0, 32, 32);
    return canvas.toDataURL("image/" + format).split(",")[1]!;
  }, { format, color });
  return { name: "synthetic." + format, mimeType: "image/" + format, buffer: Buffer.from(base64, "base64") };
}
export function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  page.on("response", response => {
    if (response.status() >= 400 && new URL(response.url()).origin === "http://127.0.0.1:3100") errors.push("HTTP " + response.status() + " " + new URL(response.url()).pathname);
  });
  return errors;
}
/**
 * O `body` anima a troca de cor (--dur-enter): medir contraste (axe ou cálculo próprio) ou tirar captura no meio dela lê um
 * cinza intermediário (já deu #656565 sob #a3a3a3 = 2,31:1 num tema que, no fim, é AA). Espera as CSSTransition acabarem, sem
 * waitForTimeout e sem relaxar nenhuma regra; `getAnimations()` já força o estilo da troca.
 */
export async function settleColorTransitions(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation instanceof CSSTransition).map((animation) => animation.finished.catch(() => undefined))));
}

/**
 * Liga ou desliga um recurso de um plano na tela do plano do master (`/master/planos/[id]`), como a pessoa faz: clica na caixa,
 * confirma no diálogo ("Isto afeta N lojas") e só então o valor é gravado. A caixa é controlada pelo servidor, então
 * `check()`/`uncheck()` do Playwright (que exigem a mudança imediata) não servem. Quem chama confere o banco depois.
 */
export async function masterSetPlanFeature(masterPage: Page, planId: string, featureName: string, enable: boolean) {
  await masterPage.goto(`/master/planos/${planId}`);
  const main = masterPage.getByRole("main");
  const checkbox = main.locator("label", { hasText: featureName }).locator('input[type="checkbox"]');
  await hydrated(checkbox);
  if ((await checkbox.isChecked()) === enable) return;
  await checkbox.click();
  const dialog = masterPage.getByRole("dialog");
  await expect(dialog).toContainText("Isto afeta");
  await dialog.getByRole("button", { name: enable ? "Liberar" : "Retirar", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(checkbox).toBeChecked({ checked: enable });
}

export async function visual(page: Page, info: TestInfo, label: string) {
  await page.screenshot({ path: info.outputPath(label + ".png"), fullPage: true });
  // Only synthetic, authenticated loopback pages. A bounded viewport image
  // lets the reviewer inspect CI evidence through GitHub without local files.
  if (info.project.name === "mobile-360") {
    const bytes = await page.screenshot({ fullPage: false });
    console.log("VEXO_VISUAL:" + label + ":" + bytes.toString("base64"));
  }
}
export async function tenantId() {
  return (await query("select id from public.tenants where slug=$1", [slug])).rows[0].id as string;
}
/** JON-272 — na criação, tudo além de nome, preço, estoque e foto fica em "Mais detalhes", recolhido: abre antes de mexer num desses campos. */
export async function openMoreDetails(page: Page) {
  const details = page.getByRole("main").getByTestId("product-more-details");
  await hydrated(details);
  if (await details.evaluate((el) => (el as HTMLDetailsElement).open)) return;
  await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
}
export async function newProduct(page: Page, name = "Produto sintético " + unique()) {
  await page.goto("/painel/produtos/novo");
  await page.getByLabel("Nome do produto", { exact: true }).fill(name);
  await page.getByLabel("Preço de venda", { exact: true }).fill("95");
  await page.getByLabel("Quantidade em estoque", { exact: true }).fill("5");
  await page.getByRole("button", { name: "Publicar produto", exact: true }).click();
  await expect(page).toHaveURL(/\/painel\/produtos\/[a-f0-9-]+\/editar$/);
  return new URL(page.url()).pathname.split("/")[3]!;
}

export async function seedBuyerProduct(stock: number, variant = false) {
  const tid = await tenantId(); const suffix = unique(); const productSlug = "buyer-" + suffix;
  const product = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,120,'active') returning id", [tid, "Produto comprador " + suffix, productSlug])).rows[0].id as string;
  let variantId: string | null = null;
  if (variant) {
    const option = (await query("insert into public.product_options(tenant_id,product_id,name,position) values($1,$2,'Cor',0) returning id", [tid,product])).rows[0].id;
    const value = (await query("insert into public.product_option_values(tenant_id,product_option_id,value,position) values($1,$2,'Preto',0) returning id", [tid,option])).rows[0].id;
    variantId = (await query("insert into public.product_variants(tenant_id,product_id,sku,price,promotional_price,option_value_ids,is_active) values($1,$2,$3,120,90,array[$4]::uuid[],true) returning id", [tid,product,"SKU-"+suffix,value])).rows[0].id as string;
  }
  await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,$3,$4)",[tid,product,variantId,stock]);
  return { tenantId: tid, productId: product, productSlug, variantId, name: "Produto comprador " + suffix };
}
export async function addBuyerProduct(page: Page, productSlug: string, variant = false) {
  await page.goto("/loja/" + slug + "/produto/" + productSlug);
  if (variant) await page.getByRole("button", { name: "Preto", exact: true }).click();
  // Antes da hidratação o botão envia o formulário pelo navegador (vai direto ao carrinho, sem o aviso): espera o React assumir.
  const add = page.getByRole("button", { name: /adicionar ao carrinho/i });
  await hydrated(add);
  await add.click();
  await expect(page.getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
}
export async function fillCheckout(page: Page, email = "buyer-" + unique() + "@example.test") {
  await page.route("**/api/address/cep?*", route => route.fulfill({ json: { status: "not_found" } }));
  await page.goto("/loja/" + slug + "/checkout");
  // O endereço e o CEP são controlados pelo React: o que se digita antes da hidratação é descartado por ela (a tela fica com o CEP
  // sem cotação e a rua vazia). Só preenche depois que o React assumiu o campo; nunca por pausa de tempo.
  await hydrated(page.getByLabel("Endereço", { exact: true }));
  await page.getByLabel("Nome completo", { exact: true }).fill("Cliente sintético " + email.split("@")[0]);
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Telefone / WhatsApp", { exact: true }).fill("11999999999");
  await page.getByLabel("CEP", { exact: true }).fill("01310100");
  await expect(page.getByRole("button", { name: "Continuar no WhatsApp", exact: true })).toBeEnabled();
  await page.getByLabel("Endereço", { exact: true }).fill("Rua Sintética");
  await page.getByLabel("Número", { exact: true }).fill("10");
  await page.getByLabel("Bairro", { exact: true }).fill("Centro");
  await page.getByLabel("Cidade", { exact: true }).fill("São Paulo");
  await page.getByLabel("Estado", { exact: true }).selectOption("SP");
  await page.locator('input[name="paymentPreference"][value="cash"]').check();
  return email;
}
/**
 * Cada pedido de teste sai de um IP de cliente próprio. O checkout limita 5 pedidos por minuto por (IP, loja) e a loja
 * de teste é compartilhada: sem isto, repetir um spec (`--repeat-each`) ou rodar vários seguidos esgota o limite e o
 * pedido é recusado com "Muitas tentativas de finalizar pedido". Não é retry nem espera: o limite continua valendo
 * (e continua testado à parte), só deixa de ser dividido entre testes que não têm a ver um com o outro.
 */
export async function withOwnClientIp(page: Page) {
  // Só uma chave de limite: 10.x.y.z sorteado (16 milhões de valores), nunca repetido entre testes na prática.
  const [a, b, c] = [...randomBytes(3)];
  const ip = `10.${a}.${b}.${c}`;
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": ip });
  return ip;
}
export function actionRequest(page: Page) {
  return page.waitForRequest(request => request.method() === "POST" && Boolean(request.headers()["next-action"]));
}
export async function replayAction(page: Page, request: import("@playwright/test").Request) {
  const headers = request.headers();
  return page.context().request.post(request.url(), {
    headers: { "next-action": headers["next-action"]!, "content-type": headers["content-type"]!, origin: "http://127.0.0.1:3100" },
    data: request.postDataBuffer()!, maxRedirects: 0,
  });
}
/** Hold both carts at the RPC entry point before releasing the concurrent checkouts.
 * Holding inventory can stall preflight work before the actual checkout request. */
export async function lockCheckoutCarts(cartIds: string[]) {
  if (process.env.E2E_ISOLATED_SUPABASE !== "1" || !["127.0.0.1", "localhost"].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error("Only disposable checkout locks.");
  if(new Set(cartIds).size!==2) throw new Error("Two independent buyer carts are required.");
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect(); await db.query("begin");
  const locked=await db.query("select id from public.carts where id=any($1::uuid[]) order by id for update",[cartIds]);
  if(locked.rowCount!==2) {await db.query("rollback");await db.end();throw new Error("Both disposable carts must exist.");}
  const pid=Number((await db.query("select pg_backend_pid() as pid")).rows[0].pid);
  return { pid, release: async () => { await db.query("commit"); await db.end(); } };
}

/**
 * JON-222 rev4 — pedido cancelado pelo lojista que recebe aprovação depois,
 * pelo mesmo caminho do webhook (`apply_payment_update`), como em
 * `tests/integration/payments-late-notification.test.ts`.
 */
export async function seedPaidAfterCancelOrder(targetSlug = slug) {
  const tid = (await query("select id from public.tenants where slug = $1", [targetSlug])).rows[0].id as string;
  const orderNumber = "PED-CANC-" + unique().toUpperCase();
  const address = { zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };
  const orderId = (await query(
    `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
     values ($1, $2, 'Cliente sintético cancelado', 'cancelado-' || $3 || '@example.test', '11912345678', $4, 120, 120) returning id`,
    [tid, orderNumber, unique(), address],
  )).rows[0].id as string;
  const preference = "pref-e2e-" + unique();
  await query("select create_payment_for_order($1, $2, 'mercadopago')", [tid, orderId]);
  await query("select attach_payment_preference($1, $2, $3)", [tid, orderId, preference]);
  await query("select apply_payment_update($1, $2, 'mercadopago', $3, 'CANCELLED', 'pix', 120)", [tid, orderId, "mp-" + unique()]);
  await query("update public.orders set status = 'CANCELLED' where id = $1", [orderId]);
  const paymentId = "mp-" + unique();
  await query("select apply_payment_update($1, $2, 'mercadopago', $3, 'APPROVED', 'pix', 120)", [tid, orderId, paymentId]);
  return { tenantId: tid, orderId, orderNumber, paymentId };
}

/** Produto ativo com opção "Cor" e variantes: nenhuma (`none`) ou todas inativas (`inactive`). */
export async function seedProductWithoutActiveVariant(kind: "none" | "inactive") {
  const tid = await tenantId(); const suffix = unique();
  const name = (kind === "none" ? "Produto sem variantes " : "Produto variantes inativas ") + suffix;
  const product = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,120,'active') returning id", [tid, name, "sem-var-" + suffix])).rows[0].id as string;
  const option = (await query("insert into public.product_options(tenant_id,product_id,name,position) values($1,$2,'Cor',0) returning id", [tid, product])).rows[0].id;
  const value = (await query("insert into public.product_option_values(tenant_id,product_option_id,value,position) values($1,$2,'Preto',0) returning id", [tid, option])).rows[0].id;
  if (kind === "inactive") {
    const variant = (await query("insert into public.product_variants(tenant_id,product_id,sku,price,option_value_ids,is_active) values($1,$2,$3,120,array[$4]::uuid[],false) returning id", [tid, product, "SKU-" + suffix, value])).rows[0].id;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,$3,5)", [tid, product, variant]);
  }
  return { tenantId: tid, productId: product, name };
}
