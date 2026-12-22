import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";

import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { getPublicEnv, getSalesChannelConfiguration, getTikTokShopEnv } from "@/lib/env";
import { finishSalesChannelOAuth, salesChannelAttemptCookie } from "@/lib/sales-channels/oauth-state";
import { connectSalesChannelAccount, setShopCipher } from "@/lib/sales-channels/repository";
import { exchangeTikTokShopCode, getTikTokShopAuthorizedShops } from "@/lib/sales-channels/tiktokshop/api";
import { TIKTOK_SHOP_CALLBACK_PATH } from "@/lib/sales-channels/tiktokshop/sign";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const CANAIS_PATH = "/painel/canais";
/** Escopos mínimos: lojas autorizadas, pedidos e produtos. */
const REQUIRED_SCOPES = ["seller.authorization.info", "seller.order.info", "seller.product.basic"];

function redirectTo(query: string) {
  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();
  const response = NextResponse.redirect(new URL(`${CANAIS_PATH}?${query}`, NEXT_PUBLIC_SITE_URL));
  // O `code` fica na URL deste callback; nunca repassar como Referer.
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "no-store");
  return response;
}

const fail = (code: string) => redirectTo(`error=${code}&channel=tiktokshop`);

/**
 * Retorno da autorização do TikTok Shop (GET com `code` e `state`).
 *
 * Ordem de validação:
 * 1. `state` assinado com a chave do canal, não expirado, e cookie do mesmo
 *    navegador que iniciou o fluxo (apagado em seguida, uso único);
 * 2. a sessão atual pertence à MESMA loja do `state` e tem
 *    `sales_channels.manage`;
 * 3. troca do `code` (uso único, 30 min) por tokens no servidor;
 * 4. vendedor (`user_type` 0), escopos de leitura concedidos, e exatamente
 *    uma loja autorizada, LOCAL e do Brasil (Get Authorized Shops);
 * 5. vínculo atômico loja TikTok↔loja VEXO (recusa loja ativa em outra loja
 *    VEXO), tokens no Vault e `shop_cipher` gravado. Nenhum token sai do
 *    servidor.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  const cookieStore = await cookies();
  const cookieName = salesChannelAttemptCookie("tiktokshop");
  const attemptCookie = cookieStore.get(cookieName)?.value;
  cookieStore.delete({ name: cookieName, path: TIKTOK_SHOP_CALLBACK_PATH });

  if (!code || !state || code.length > 512) return fail("oauth_denied");

  if (!getSalesChannelConfiguration().tiktokshop) return fail("not_configured");
  let env;
  try {
    env = getTikTokShopEnv();
  } catch {
    return fail("not_configured");
  }

  const verified = finishSalesChannelOAuth(state, attemptCookie, "tiktokshop", env.OAUTH_STATE_SECRET);
  if (!verified) return fail("invalid_state");

  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.id !== verified.tenantId) return fail("session_mismatch");
  const { data: allowed } = await supabase.rpc("has_permission", {
    p_tenant_id: verified.tenantId,
    p_permission_key: "sales_channels.manage",
  });
  if (!allowed) return fail("session_mismatch");

  const config = { appKey: env.TIKTOK_SHOP_APP_KEY, appSecret: env.TIKTOK_SHOP_APP_SECRET };
  let tokens;
  try {
    tokens = await exchangeTikTokShopCode(config, code);
  } catch {
    return fail("exchange_failed");
  }
  if (tokens.userType !== null && tokens.userType !== 0) return fail("unsupported_account");
  if (tokens.grantedScopes.length > 0 && !REQUIRED_SCOPES.every((s) => tokens.grantedScopes.includes(s))) {
    return fail("missing_scopes");
  }

  let shops;
  try {
    shops = await getTikTokShopAuthorizedShops(config, tokens.accessToken);
  } catch {
    return fail("exchange_failed");
  }
  if (shops.length !== 1) return fail("multiple_shops");
  const shop = shops[0]!;
  if (shop.region !== "BR" || shop.sellerType !== "LOCAL") return fail("unsupported_region");

  const result = await connectSalesChannelAccount({
    tenantId: verified.tenantId,
    channel: "tiktokshop",
    externalAccountId: shop.id,
    externalAccountName: shop.name ?? tokens.sellerName,
    externalSiteId: "BR",
    tokens,
  });
  if (!result.ok) return fail(result.reason === "account_in_use" ? "account_in_use" : "save_failed");
  try {
    await setShopCipher(result.connectionId, shop.cipher);
  } catch {
    return fail("save_failed");
  }

  return redirectTo("connected=tiktokshop");
}
