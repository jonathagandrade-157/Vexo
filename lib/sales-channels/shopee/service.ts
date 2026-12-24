import "server-only";

import { getShopeeEnv } from "@/lib/env";
import { createSyncStore, createTokenStore, type ConnectionRow } from "../repository";
import { runChannelSync, type SyncOutcome } from "../sync";
import { getValidAccessToken } from "../tokens";
import { createShopeeAdapter } from "./adapter";
import { refreshShopeeToken, type ShopeeAppConfig, type ShopeeShopAuth } from "./api";

export function shopeeAppConfig(): ShopeeAppConfig {
  const env = getShopeeEnv();
  return { partnerId: env.SHOPEE_PARTNER_ID, partnerKey: env.SHOPEE_PARTNER_KEY, environment: env.SHOPEE_ENVIRONMENT };
}

/**
 * Credenciais de loja válidas para a conexão, renovando o token quando
 * necessário. A renovação da Shopee gira o refresh_token (o anterior deixa de
 * valer); o lease de `getValidAccessToken` garante uma única renovação por vez.
 */
export function shopeeAuthProvider(connection: ConnectionRow): () => Promise<ShopeeShopAuth> {
  const config = shopeeAppConfig();
  const tokenStore = createTokenStore(connection.tenant_id);
  return async () => {
    const accessToken = await getValidAccessToken(connection.id, {
      store: tokenStore,
      refresh: (refreshToken) => refreshShopeeToken(config, { refreshToken, shopId: connection.external_account_id }),
    });
    return { ...config, accessToken, shopId: connection.external_account_id };
  };
}

/** Sincroniza os pedidos de uma loja Shopee até `deadline`. */
export async function syncShopeeConnection(connection: ConnectionRow, trigger: "manual" | "scheduled", deadline: number): Promise<SyncOutcome> {
  return runChannelSync({
    connectionId: connection.id,
    trigger,
    store: createSyncStore(connection),
    adapter: createShopeeAdapter({ getAuth: shopeeAuthProvider(connection) }),
    deadline,
  });
}
