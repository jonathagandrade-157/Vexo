import "server-only";

import { getTikTokShopEnv } from "@/lib/env";
import { createSyncStore, createTokenStore, getShopCipher, type ConnectionRow } from "../repository";
import { runChannelSync, type SyncOutcome } from "../sync";
import { ConnectionUnavailableError, getValidAccessToken } from "../tokens";
import { createTikTokShopAdapter } from "./adapter";
import { refreshTikTokShopToken, type TikTokShopAppConfig, type TikTokShopAuth } from "./api";

export function tiktokShopAppConfig(): TikTokShopAppConfig {
  const env = getTikTokShopEnv();
  return { appKey: env.TIKTOK_SHOP_APP_KEY, appSecret: env.TIKTOK_SHOP_APP_SECRET };
}

/**
 * Credenciais válidas da loja, renovando o token quando necessário (o lease
 * de `getValidAccessToken` garante uma única renovação por vez). Sem
 * shop_cipher gravado, a conexão precisa ser refeita.
 */
export function tiktokShopAuthProvider(connection: ConnectionRow): () => Promise<TikTokShopAuth> {
  const config = tiktokShopAppConfig();
  const tokenStore = createTokenStore(connection.tenant_id);
  let cipher: string | null = null;
  return async () => {
    cipher = cipher ?? (await getShopCipher(connection.id));
    if (!cipher) throw new ConnectionUnavailableError("needs_reconnection");
    const accessToken = await getValidAccessToken(connection.id, {
      store: tokenStore,
      refresh: (refreshToken) => refreshTikTokShopToken(config, refreshToken),
    });
    return { ...config, accessToken, shopCipher: cipher };
  };
}

/** Sincroniza os pedidos de uma loja do TikTok Shop até `deadline`. */
export async function syncTikTokShopConnection(connection: ConnectionRow, trigger: "manual" | "scheduled", deadline: number): Promise<SyncOutcome> {
  return runChannelSync({
    connectionId: connection.id,
    trigger,
    store: createSyncStore(connection),
    adapter: createTikTokShopAdapter({ getAuth: tiktokShopAuthProvider(connection) }),
    deadline,
  });
}
