import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";

import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { getPublicEnv, getSalesChannelConfiguration, getShopeeEnv } from "@/lib/env";
import { finishSalesChannelOAuth, salesChannelAttemptCookie } from "@/lib/sales-channels/oauth-state";
import { connectSalesChannelAccount } from "@/lib/sales-channels/repository";
import { exchangeShopeeCode, getShopeeShopInfo } from "@/lib/sales-channels/shopee/api";
import { SHOPEE_CALLBACK_PATH } from "@/lib/sales-channels/shopee/sign";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const CANAIS_PATH = "/painel/canais";
const ID = /^\d{1,20}$/;

function redirectTo(query: string) {
  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();
  const response = NextResponse.redirect(new URL(`${CANAIS_PATH}?${query}`, NEXT_PUBLIC_SITE_URL));
  // O `code` fica na URL deste callback; nunca repassar como Referer.
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "no-store");
  return response;
}

const fail = (code: string) => redirectTo(`error=${code}&channel=shopee`);

/**
 * Retorno da autorização da Shopee (GET com `code`, `state` e `shop_id` ou
 * `main_account_id`).
 *
 * Ordem de validação:
 * 1. `state` assinado com a chave do canal, não expirado, e cookie do mesmo
 *    navegador que iniciou o fluxo (apagado em seguida, uso único);
 * 2. a sessão atual pertence à MESMA loja do `state` e tem
 *    `sales_channels.manage`;
 * 3. troca do `code` (uso único, 10 min) por tokens no servidor;
 * 4. uma única loja autorizada, e ela é da Shopee Brasil (`get_shop_info`);
 * 5. vínculo atômico loja Shopee↔loja VEXO (recusa loja ativa em outra
 *    loja VEXO), com os tokens no Vault. Nenhum token sai do servidor.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const shopIdParam = url.searchParams.get("shop_id");
  const mainAccountParam = url.searchParams.get("main_account_id");

  const cookieStore = await cookies();
  const cookieName = salesChannelAttemptCookie("shopee");
  const attemptCookie = cookieStore.get(cookieName)?.value;
  cookieStore.delete({ name: cookieName, path: SHOPEE_CALLBACK_PATH });

  const shopId = shopIdParam && ID.test(shopIdParam) ? shopIdParam : null;
  const mainAccountId = mainAccountParam && ID.test(mainAccountParam) ? mainAccountParam : null;
  if (!code || !state || (!shopId && !mainAccountId)) {
    return fail("oauth_denied");
  }

  if (!getSalesChannelConfiguration().shopee) {
    return fail("not_configured");
  }
  let env;
  try {
    env = getShopeeEnv();
  } catch {
    return fail("not_configured");
  }

  const verified = finishSalesChannelOAuth(state, attemptCookie, "shopee", env.OAUTH_STATE_SECRET);
  if (!verified) {
    return fail("invalid_state");
  }

  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.id !== verified.tenantId) {
    return fail("session_mismatch");
  }
  const { data: allowed } = await supabase.rpc("has_permission", {
    p_tenant_id: verified.tenantId,
    p_permission_key: "sales_channels.manage",
  });
  if (!allowed) {
    return fail("session_mismatch");
  }

  const config = { partnerId: env.SHOPEE_PARTNER_ID, partnerKey: env.SHOPEE_PARTNER_KEY, environment: env.SHOPEE_ENVIRONMENT };
  let tokens;
  try {
    tokens = await exchangeShopeeCode(config, { code, shopId, mainAccountId });
  } catch {
    return fail("exchange_failed");
  }

  // Conta principal pode autorizar várias lojas; a VEXO liga uma por loja.
  const authorizedShop = shopId ?? (tokens.shopIds.length === 1 ? tokens.shopIds[0]! : null);
  if (!authorizedShop) return fail("multiple_shops");
  if (shopId && tokens.shopIds.length > 0 && !tokens.shopIds.includes(shopId)) return fail("exchange_failed");

  let shop;
  try {
    shop = await getShopeeShopInfo({ ...config, accessToken: tokens.accessToken, shopId: authorizedShop });
  } catch {
    return fail("exchange_failed");
  }
  if (shop.region !== "BR") {
    return fail("unsupported_region");
  }

  const result = await connectSalesChannelAccount({
    tenantId: verified.tenantId,
    channel: "shopee",
    externalAccountId: authorizedShop,
    externalAccountName: shop.shopName,
    externalSiteId: "BR",
    tokens,
  });
  if (!result.ok) {
    return fail(result.reason === "account_in_use" ? "account_in_use" : "save_failed");
  }

  return redirectTo("connected=shopee");
}
