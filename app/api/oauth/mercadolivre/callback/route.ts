import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";

import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { getMercadoLivreEnv, getPublicEnv, getSalesChannelConfiguration } from "@/lib/env";
import { getMercadoLivreUser } from "@/lib/sales-channels/mercadolivre/api";
import { exchangeMercadoLivreCode, MERCADO_LIVRE_CALLBACK_PATH } from "@/lib/sales-channels/mercadolivre/oauth";
import { finishSalesChannelOAuth, salesChannelAttemptCookie } from "@/lib/sales-channels/oauth-state";
import { connectSalesChannelAccount } from "@/lib/sales-channels/repository";
import { ChannelApiError } from "@/lib/sales-channels/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const CANAIS_PATH = "/painel/canais";

function redirectTo(query: string) {
  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();
  const response = NextResponse.redirect(new URL(`${CANAIS_PATH}?${query}`, NEXT_PUBLIC_SITE_URL));
  // O `code` e o `state` ficam na URL deste callback; nunca repassar como Referer.
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * Retorno do OAuth do Mercado Livre (GET com `code` e `state`).
 *
 * Ordem de validação:
 * 1. `state` assinado com a chave do canal e não expirado, e cookie PKCE
 *    do mesmo navegador que iniciou o fluxo (apagado em seguida, uso único);
 * 2. a sessão atual pertence à MESMA loja do `state` e tem
 *    `sales_channels.manage` (o navegador pode ter trocado de conta no meio);
 * 3. troca do `code` por tokens no servidor, com o verifier PKCE;
 * 4. leitura da conta autorizada (`/users/{user_id}`) — só contas MLB;
 * 5. vínculo atômico conta↔loja no banco (recusa conta ativa em outra loja)
 *    com os tokens gravados no Vault. Nenhum token sai do servidor.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  const cookieStore = await cookies();
  const cookieName = salesChannelAttemptCookie("mercadolivre");
  const attemptCookie = cookieStore.get(cookieName)?.value;
  cookieStore.delete({ name: cookieName, path: MERCADO_LIVRE_CALLBACK_PATH });

  if (url.searchParams.get("error") || !code || !state) {
    return redirectTo("error=oauth_denied");
  }

  if (!getSalesChannelConfiguration().mercadolivre) {
    return redirectTo("error=not_configured");
  }
  const env = getMercadoLivreEnv();

  const verified = finishSalesChannelOAuth(state, attemptCookie, "mercadolivre", env.OAUTH_STATE_SECRET);
  if (!verified) {
    return redirectTo("error=invalid_state");
  }

  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.id !== verified.tenantId) {
    return redirectTo("error=session_mismatch");
  }
  const { data: allowed } = await supabase.rpc("has_permission", {
    p_tenant_id: verified.tenantId,
    p_permission_key: "sales_channels.manage",
  });
  if (!allowed) {
    return redirectTo("error=session_mismatch");
  }

  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();
  let tokens;
  try {
    tokens = await exchangeMercadoLivreCode({
      clientId: env.MERCADO_LIVRE_CLIENT_ID,
      clientSecret: env.MERCADO_LIVRE_CLIENT_SECRET,
      code,
      redirectUri: `${NEXT_PUBLIC_SITE_URL}${MERCADO_LIVRE_CALLBACK_PATH}`,
      codeVerifier: verified.codeVerifier,
    });
  } catch (err) {
    if (err instanceof ChannelApiError && err.code === "OPERATOR_USER") return redirectTo("error=operator_user");
    return redirectTo("error=exchange_failed");
  }

  let account;
  try {
    account = await getMercadoLivreUser(tokens.accessToken, tokens.userId);
  } catch {
    return redirectTo("error=exchange_failed");
  }
  if (account.id !== tokens.userId) {
    return redirectTo("error=exchange_failed");
  }
  if (account.siteId !== "MLB") {
    return redirectTo("error=unsupported_site");
  }

  const result = await connectSalesChannelAccount({
    tenantId: verified.tenantId,
    channel: "mercadolivre",
    externalAccountId: account.id,
    externalAccountName: account.nickname,
    externalSiteId: account.siteId,
    tokens,
  });
  if (!result.ok) {
    return redirectTo(`error=${result.reason === "account_in_use" ? "account_in_use" : "save_failed"}`);
  }

  return redirectTo("connected=mercadolivre");
}
