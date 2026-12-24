import "server-only";

import { getMercadoLivreEnv } from "@/lib/env";
import { createSyncStore, createTokenStore, type ConnectionRow } from "../repository";
import { runChannelSync, type SyncOutcome } from "../sync";
import { getValidAccessToken } from "../tokens";
import { createMercadoLivreAdapter } from "./adapter";
import { refreshMercadoLivreToken } from "./oauth";

/** Token válido da conexão, renovado quando preciso (com trava contra renovação dupla). */
export function mercadoLivreAccessTokenProvider(connection: ConnectionRow): () => Promise<string> {
  const env = getMercadoLivreEnv();
  const tokenStore = createTokenStore(connection.tenant_id);
  return () =>
    getValidAccessToken(connection.id, {
      store: tokenStore,
      refresh: (refreshToken) =>
        refreshMercadoLivreToken({ clientId: env.MERCADO_LIVRE_CLIENT_ID, clientSecret: env.MERCADO_LIVRE_CLIENT_SECRET, refreshToken }),
    });
}

/** Sincroniza os pedidos de uma conexão do Mercado Livre até `deadline`. */
export async function syncMercadoLivreConnection(connection: ConnectionRow, trigger: "manual" | "scheduled", deadline: number): Promise<SyncOutcome> {
  const getAccessToken = mercadoLivreAccessTokenProvider(connection);

  return runChannelSync({
    connectionId: connection.id,
    trigger,
    store: createSyncStore(connection),
    adapter: createMercadoLivreAdapter({ sellerId: connection.external_account_id, getAccessToken }),
    deadline,
  });
}
