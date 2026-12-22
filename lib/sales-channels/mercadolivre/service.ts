import "server-only";

import { getMercadoLivreEnv } from "@/lib/env";
import { createSyncStore, createTokenStore, type ConnectionRow } from "../repository";
import { runChannelSync, type SyncOutcome } from "../sync";
import { getValidAccessToken } from "../tokens";
import { createMercadoLivreAdapter } from "./adapter";
import { refreshMercadoLivreToken } from "./oauth";

/** Sincroniza os pedidos de uma conexão do Mercado Livre até `deadline`. */
export async function syncMercadoLivreConnection(connection: ConnectionRow, trigger: "manual" | "scheduled", deadline: number): Promise<SyncOutcome> {
  const env = getMercadoLivreEnv();
  const tokenStore = createTokenStore(connection.tenant_id);
  const getAccessToken = () =>
    getValidAccessToken(connection.id, {
      store: tokenStore,
      refresh: (refreshToken) =>
        refreshMercadoLivreToken({ clientId: env.MERCADO_LIVRE_CLIENT_ID, clientSecret: env.MERCADO_LIVRE_CLIENT_SECRET, refreshToken }),
    });

  return runChannelSync({
    connectionId: connection.id,
    trigger,
    store: createSyncStore(connection),
    adapter: createMercadoLivreAdapter({ sellerId: connection.external_account_id, getAccessToken }),
    deadline,
  });
}
