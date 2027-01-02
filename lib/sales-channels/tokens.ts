import { ChannelApiError, type ChannelTokens } from "./types";

/**
 * Obtenção de um access token válido com renovação serializada.
 *
 * O refresh_token do Mercado Livre é de uso único: se duas execuções
 * renovarem ao mesmo tempo, a segunda recebe invalid_grant e a conexão
 * cai. Por isso a renovação só acontece depois de reivindicar o lease
 * (`sales_channel_acquire_refresh_lease`, um UPDATE atômico no banco);
 * quem não consegue o lease espera a outra execução gravar o token novo.
 *
 * As dependências são injetadas para que o comportamento concorrente
 * seja testável sem rede nem banco.
 */
export interface StoredCredentials {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  refreshExpiresAt: Date | null;
}

export type LeaseResult =
  | { claimed: true; refreshToken: string | null }
  | { claimed: false; reason: "not_needed" | "already_refreshing" | "not_connected" };

export interface TokenStore {
  getCredentials(connectionId: string): Promise<StoredCredentials | null>;
  acquireRefreshLease(connectionId: string, marginSeconds: number, leaseSeconds: number): Promise<LeaseResult>;
  releaseRefreshLease(connectionId: string): Promise<void>;
  storeRefreshedTokens(connectionId: string, tokens: ChannelTokens): Promise<boolean>;
  markNeedsReconnection(connectionId: string, errorCode: string): Promise<void>;
}

export type TokenRefresher = (refreshToken: string) => Promise<ChannelTokens>;

export const REFRESH_MARGIN_SECONDS = 300;
export const REFRESH_LEASE_SECONDS = 60;

export class ConnectionUnavailableError extends Error {
  readonly code: "not_connected" | "needs_reconnection" | "refresh_in_progress";
  constructor(code: "not_connected" | "needs_reconnection" | "refresh_in_progress") {
    super(code);
    this.name = "ConnectionUnavailableError";
    this.code = code;
  }
}

function isFresh(credentials: StoredCredentials, now: number): boolean {
  return credentials.expiresAt === null || credentials.expiresAt.getTime() > now + REFRESH_MARGIN_SECONDS * 1000;
}

function stillUsable(credentials: StoredCredentials, now: number): boolean {
  return credentials.expiresAt === null || credentials.expiresAt.getTime() > now + 30_000;
}

export async function getValidAccessToken(
  connectionId: string,
  deps: {
    store: TokenStore;
    refresh: TokenRefresher;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    waitAttempts?: number;
  },
): Promise<string> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const credentials = await deps.store.getCredentials(connectionId);
  if (!credentials) throw new ConnectionUnavailableError("not_connected");
  if (isFresh(credentials, now())) return credentials.accessToken;

  const lease = await deps.store.acquireRefreshLease(connectionId, REFRESH_MARGIN_SECONDS, REFRESH_LEASE_SECONDS);

  if (lease.claimed) {
    if (!lease.refreshToken) {
      await deps.store.releaseRefreshLease(connectionId);
      if (stillUsable(credentials, now())) return credentials.accessToken;
      await deps.store.markNeedsReconnection(connectionId, "missing_refresh_token");
      throw new ConnectionUnavailableError("needs_reconnection");
    }
    let tokens: ChannelTokens;
    try {
      tokens = await deps.refresh(lease.refreshToken);
    } catch (err) {
      if (err instanceof ChannelApiError && err.code === "INVALID_GRANT") {
        // Só invalid_grant indica autorização revogada/expirada. Falhas
        // transitórias nunca derrubam a conexão.
        await deps.store.markNeedsReconnection(connectionId, "invalid_grant");
        throw new ConnectionUnavailableError("needs_reconnection");
      }
      await deps.store.releaseRefreshLease(connectionId);
      if (stillUsable(credentials, now())) return credentials.accessToken;
      throw err;
    }
    const stored = await deps.store.storeRefreshedTokens(connectionId, tokens);
    if (!stored) throw new ConnectionUnavailableError("not_connected");
    return tokens.accessToken;
  }

  if (lease.reason === "not_connected") throw new ConnectionUnavailableError("not_connected");

  // not_needed (outra execução acabou de renovar) ou already_refreshing.
  const attempts = lease.reason === "not_needed" ? 1 : (deps.waitAttempts ?? 4);
  for (let i = 0; i < attempts; i++) {
    if (lease.reason === "already_refreshing") await sleep(750 * (i + 1));
    const latest = await deps.store.getCredentials(connectionId);
    if (!latest) throw new ConnectionUnavailableError("not_connected");
    if (isFresh(latest, now())) return latest.accessToken;
  }
  if (stillUsable(credentials, now())) return credentials.accessToken;
  throw new ConnectionUnavailableError("refresh_in_progress");
}
