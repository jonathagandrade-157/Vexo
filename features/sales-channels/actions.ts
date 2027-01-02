"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { getMercadoLivreEnv, getPublicEnv, getSalesChannelConfiguration, getShopeeEnv, getTikTokShopEnv } from "@/lib/env";
import { buildMercadoLivreAuthorizeUrl, MERCADO_LIVRE_CALLBACK_PATH, revokeMercadoLivreAuthorization } from "@/lib/sales-channels/mercadolivre/oauth";
import { SALES_CHANNEL_ATTEMPT_TTL_SECONDS, salesChannelAttemptCookie, startSalesChannelOAuth } from "@/lib/sales-channels/oauth-state";
import { createTokenStore, disconnectSalesChannel, getConnectionForTenant } from "@/lib/sales-channels/repository";
import { isSyncableChannel, syncSalesChannelConnection } from "@/lib/sales-channels/service";
import { syncShopeeCatalog } from "@/lib/sales-channels/shopee/catalog";
import { buildShopeeAuthorizeUrl, SHOPEE_CALLBACK_PATH } from "@/lib/sales-channels/shopee/sign";
import { syncTikTokShopCatalog } from "@/lib/sales-channels/tiktokshop/catalog";
import { buildTikTokShopAuthorizeUrl, TIKTOK_SHOP_CALLBACK_PATH } from "@/lib/sales-channels/tiktokshop/sign";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { describeSalesChannelError, salesChannelSchema, type SalesChannelActionState } from "./schema";

const CANAIS_PATH = "/painel/canais";
/** Sincronização manual roda dentro da requisição; o restante fica para o cron. */
const MANUAL_SYNC_BUDGET_MS = 20_000;

async function resolveTenantAndPermission(permissionKey: string): Promise<{ tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) {
    return { error: "Nenhuma loja configurada para esta conta." };
  }

  const { data: allowed } = await supabase.rpc("has_permission", {
    p_tenant_id: membership.tenant.id,
    p_permission_key: permissionKey,
  });
  if (!allowed) {
    return { error: "Você não tem permissão para esta ação." };
  }

  const billingCheck = await checkBillingWriteAccess(supabase, membership.tenant.id);
  if (!billingCheck.allowed) return { error: billingCheck.message! };

  return { tenantId: membership.tenant.id };
}

/**
 * Inicia o OAuth do Mercado Livre. O `state` carrega a loja já autorizada
 * (assinado com chave própria do canal) e o cookie HttpOnly guarda o
 * verifier PKCE, restrito ao caminho do callback. Nenhum token é trocado
 * aqui.
 */
export async function connectMercadoLivreAction(
  _prevState: SalesChannelActionState,
  _formData: FormData,
): Promise<SalesChannelActionState> {
  const resolved = await resolveTenantAndPermission("sales_channels.manage");
  if ("error" in resolved) return { status: "error", message: resolved.error };

  if (!getSalesChannelConfiguration().mercadolivre) {
    return { status: "error", message: describeSalesChannelError("not_configured") };
  }

  const env = getMercadoLivreEnv();
  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();
  const attempt = startSalesChannelOAuth(resolved.tenantId, "mercadolivre", env.OAUTH_STATE_SECRET);
  const cookieStore = await cookies();
  cookieStore.set(salesChannelAttemptCookie("mercadolivre"), attempt.cookieValue, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: MERCADO_LIVRE_CALLBACK_PATH,
    maxAge: SALES_CHANNEL_ATTEMPT_TTL_SECONDS,
  });

  redirect(
    buildMercadoLivreAuthorizeUrl({
      clientId: env.MERCADO_LIVRE_CLIENT_ID,
      redirectUri: `${NEXT_PUBLIC_SITE_URL}${MERCADO_LIVRE_CALLBACK_PATH}`,
      state: attempt.state,
      codeChallenge: attempt.codeChallenge,
    }),
  );
}

/**
 * Inicia a autorização da Shopee. Mesmo desenho do Mercado Livre: `state`
 * assinado com a chave do canal e cookie HttpOnly no caminho do callback
 * (a Shopee não usa PKCE; o cookie amarra o retorno ao mesmo navegador).
 */
export async function connectShopeeAction(_prevState: SalesChannelActionState, _formData: FormData): Promise<SalesChannelActionState> {
  const resolved = await resolveTenantAndPermission("sales_channels.manage");
  if ("error" in resolved) return { status: "error", message: resolved.error };

  if (!getSalesChannelConfiguration().shopee) {
    return { status: "error", message: describeSalesChannelError("not_configured", "shopee") };
  }

  const env = getShopeeEnv();
  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();
  const attempt = startSalesChannelOAuth(resolved.tenantId, "shopee", env.OAUTH_STATE_SECRET);
  const cookieStore = await cookies();
  cookieStore.set(salesChannelAttemptCookie("shopee"), attempt.cookieValue, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: SHOPEE_CALLBACK_PATH,
    maxAge: SALES_CHANNEL_ATTEMPT_TTL_SECONDS,
  });

  redirect(
    buildShopeeAuthorizeUrl({
      environment: env.SHOPEE_ENVIRONMENT,
      partnerId: env.SHOPEE_PARTNER_ID,
      redirectUri: `${NEXT_PUBLIC_SITE_URL}${SHOPEE_CALLBACK_PATH}`,
      state: attempt.state,
    }),
  );
}

/**
 * Inicia a autorização do TikTok Shop (link de autorização do serviço do
 * app). Mesmo desenho dos outros canais: `state` assinado com a chave do
 * canal e cookie HttpOnly no caminho do callback. A URL de retorno é a
 * cadastrada no Partner Center (não vai no link).
 */
export async function connectTikTokShopAction(_prevState: SalesChannelActionState, _formData: FormData): Promise<SalesChannelActionState> {
  const resolved = await resolveTenantAndPermission("sales_channels.manage");
  if ("error" in resolved) return { status: "error", message: resolved.error };

  if (!getSalesChannelConfiguration().tiktokshop) {
    return { status: "error", message: describeSalesChannelError("not_configured", "tiktokshop") };
  }

  const env = getTikTokShopEnv();
  const attempt = startSalesChannelOAuth(resolved.tenantId, "tiktokshop", env.OAUTH_STATE_SECRET);
  const cookieStore = await cookies();
  cookieStore.set(salesChannelAttemptCookie("tiktokshop"), attempt.cookieValue, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: TIKTOK_SHOP_CALLBACK_PATH,
    maxAge: SALES_CHANNEL_ATTEMPT_TTL_SECONDS,
  });

  redirect(buildTikTokShopAuthorizeUrl({ serviceId: env.TIKTOK_SHOP_SERVICE_ID, state: attempt.state }));
}

/**
 * Desconecta a conta: tenta revogar a autorização no Mercado Livre (melhor
 * esforço) e apaga os tokens do Vault. Os pedidos já importados ficam
 * visíveis no histórico.
 */
export async function disconnectSalesChannelAction(
  _prevState: SalesChannelActionState,
  formData: FormData,
): Promise<SalesChannelActionState> {
  const channel = salesChannelSchema.safeParse(formData.get("channel"));
  if (!channel.success) return { status: "error", message: "Canal inválido." };

  const resolved = await resolveTenantAndPermission("sales_channels.manage");
  if ("error" in resolved) return { status: "error", message: resolved.error };

  const connection = await getConnectionForTenant(resolved.tenantId, channel.data);
  if (!connection || connection.status === "disconnected") {
    return { status: "error", message: "Não há conta conectada neste canal." };
  }

  if (channel.data === "mercadolivre" && connection.status === "connected" && getSalesChannelConfiguration().mercadolivre) {
    try {
      const credentials = await createTokenStore(resolved.tenantId).getCredentials(connection.id);
      if (credentials) {
        await revokeMercadoLivreAuthorization({
          accessToken: credentials.accessToken,
          userId: connection.external_account_id,
          appId: getMercadoLivreEnv().MERCADO_LIVRE_CLIENT_ID,
        });
      }
    } catch {
      // A revogação remota é melhor esforço: os tokens locais são apagados
      // de qualquer forma, e o lojista pode revogar pelo próprio Mercado Livre.
    }
  }

  try {
    const ok = await disconnectSalesChannel({ connectionId: connection.id, tenantId: resolved.tenantId, status: "disconnected", errorCode: null });
    if (!ok) return { status: "error", message: "Não foi possível desconectar. Tente novamente." };
  } catch {
    return { status: "error", message: "Não foi possível desconectar. Tente novamente." };
  }

  revalidatePath(CANAIS_PATH);
  return { status: "success", message: "Conta desconectada. Os pedidos já importados continuam no histórico." };
}

export async function syncSalesChannelNowAction(
  _prevState: SalesChannelActionState,
  formData: FormData,
): Promise<SalesChannelActionState> {
  const channel = salesChannelSchema.safeParse(formData.get("channel"));
  if (!channel.success || !isSyncableChannel(channel.data)) return { status: "error", message: "Canal inválido." };

  const resolved = await resolveTenantAndPermission("sales_channels.manage");
  if ("error" in resolved) return { status: "error", message: resolved.error };

  if (!getSalesChannelConfiguration()[channel.data]) {
    return { status: "error", message: describeSalesChannelError("not_configured", channel.data) };
  }

  const connection = await getConnectionForTenant(resolved.tenantId, channel.data);
  if (!connection || connection.status !== "connected") {
    return { status: "error", message: "Conecte a conta antes de sincronizar." };
  }

  let outcome;
  try {
    outcome = await syncSalesChannelConnection(connection, "manual", Date.now() + MANUAL_SYNC_BUDGET_MS);
  } catch {
    revalidatePath(CANAIS_PATH);
    return { status: "error", message: "Não foi possível sincronizar agora. Tente novamente." };
  }

  revalidatePath(CANAIS_PATH);
  revalidatePath(`${CANAIS_PATH}/pedidos`);
  const imported = outcome.counters.inserted;
  const updated = outcome.counters.updated;
  switch (outcome.status) {
    case "succeeded":
      return { status: "success", message: `Sincronização concluída: ${imported} pedido(s) novo(s), ${updated} atualizado(s).` };
    case "interrupted":
      return { status: "success", message: `Parte dos pedidos foi sincronizada (${imported} novo(s), ${updated} atualizado(s)). O restante continua automaticamente.` };
    default:
      return { status: "error", message: describeSalesChannelError(outcome.errorCode, channel.data) };
  }
}

/**
 * Lê o catálogo de anúncios da loja Shopee (somente leitura) dentro da
 * requisição; leituras longas continuam de onde pararam no próximo clique.
 */
export async function syncShopeeCatalogAction(
  _prevState: SalesChannelActionState,
  _formData: FormData,
): Promise<SalesChannelActionState> {
  const resolved = await resolveTenantAndPermission("sales_channels.manage");
  if ("error" in resolved) return { status: "error", message: resolved.error };

  if (!getSalesChannelConfiguration().shopee) {
    return { status: "error", message: describeSalesChannelError("not_configured", "shopee") };
  }

  const connection = await getConnectionForTenant(resolved.tenantId, "shopee");
  if (!connection || connection.status !== "connected") {
    return { status: "error", message: "Conecte a loja Shopee antes de ler os anúncios." };
  }

  let result;
  try {
    result = await syncShopeeCatalog(connection, Date.now() + MANUAL_SYNC_BUDGET_MS);
  } catch {
    return { status: "error", message: "Não foi possível ler os anúncios agora. Tente novamente." };
  }
  revalidatePath(CANAIS_PATH);
  revalidatePath(`${CANAIS_PATH}/anuncios`);
  if (result.completed) return { status: "success", message: `Anúncios atualizados: ${result.saved} linha(s) lida(s).` };
  if (result.errorCode === "time_budget_exceeded") {
    return { status: "success", message: `${result.saved} linha(s) lida(s). Clique de novo para continuar a leitura.` };
  }
  return { status: "error", message: describeSalesChannelError(result.errorCode, "shopee") };
}

/** Lê o catálogo de produtos da loja do TikTok Shop (somente leitura), como na Shopee. */
export async function syncTikTokShopCatalogAction(
  _prevState: SalesChannelActionState,
  _formData: FormData,
): Promise<SalesChannelActionState> {
  const resolved = await resolveTenantAndPermission("sales_channels.manage");
  if ("error" in resolved) return { status: "error", message: resolved.error };

  if (!getSalesChannelConfiguration().tiktokshop) {
    return { status: "error", message: describeSalesChannelError("not_configured", "tiktokshop") };
  }

  const connection = await getConnectionForTenant(resolved.tenantId, "tiktokshop");
  if (!connection || connection.status !== "connected") {
    return { status: "error", message: "Conecte a loja do TikTok Shop antes de ler os anúncios." };
  }

  let result;
  try {
    result = await syncTikTokShopCatalog(connection, Date.now() + MANUAL_SYNC_BUDGET_MS);
  } catch {
    return { status: "error", message: "Não foi possível ler os anúncios agora. Tente novamente." };
  }
  revalidatePath(CANAIS_PATH);
  revalidatePath(`${CANAIS_PATH}/anuncios`);
  if (result.completed) return { status: "success", message: `Anúncios atualizados: ${result.saved} linha(s) lida(s).` };
  if (result.errorCode === "time_budget_exceeded") {
    return { status: "success", message: `${result.saved} linha(s) lida(s). Clique de novo para continuar a leitura.` };
  }
  return { status: "error", message: describeSalesChannelError(result.errorCode, "tiktokshop") };
}
