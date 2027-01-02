import { createHmac } from "node:crypto";

import { createOAuthAttempt, createOAuthState, OAUTH_ATTEMPT_TTL_SECONDS, verifyOAuthAttempt, verifyOAuthState } from "@/lib/security/oauth-state";
import type { SalesChannel } from "./types";

/**
 * `state` e PKCE dos canais de venda, reaproveitando lib/security/oauth-state.ts.
 * A chave HMAC é derivada de OAUTH_STATE_SECRET por canal: um `state`
 * emitido para o Mercado Pago, o Melhor Envio ou outro canal nunca é
 * aceito no callback deste canal, mesmo com o mesmo segredo base.
 */
export function salesChannelStateKey(baseSecret: string, channel: SalesChannel): string {
  return createHmac("sha256", baseSecret).update(`vexo:sales-channel-oauth:${channel}`).digest("base64url");
}

export function salesChannelAttemptCookie(channel: SalesChannel): string {
  return `vexo_sc_${channel}_oauth`;
}

export const SALES_CHANNEL_ATTEMPT_TTL_SECONDS = OAUTH_ATTEMPT_TTL_SECONDS;

export function startSalesChannelOAuth(
  tenantId: string,
  channel: SalesChannel,
  baseSecret: string,
): { state: string; cookieValue: string; codeChallenge: string } {
  const key = salesChannelStateKey(baseSecret, channel);
  const state = createOAuthState(tenantId, key);
  const attempt = createOAuthAttempt(state, key);
  return { state, cookieValue: attempt.cookieValue, codeChallenge: attempt.codeChallenge };
}

/** Devolve o tenant do `state` e o verifier PKCE, ou null se qualquer verificação falhar. */
export function finishSalesChannelOAuth(
  state: string,
  cookieValue: string | undefined,
  channel: SalesChannel,
  baseSecret: string,
): { tenantId: string; codeVerifier: string } | null {
  const key = salesChannelStateKey(baseSecret, channel);
  const verified = verifyOAuthState(state, key);
  const codeVerifier = verifyOAuthAttempt(state, cookieValue, key);
  if (!verified || !codeVerifier) return null;
  return { tenantId: verified.tenantId, codeVerifier };
}
