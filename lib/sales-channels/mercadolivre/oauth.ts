import "server-only";

import { channelFetchJson } from "../http";
import { ChannelApiError, type ChannelApiErrorCode, type ChannelTokens } from "../types";

/**
 * OAuth 2.0 do Mercado Livre (Authorization Code + PKCE S256).
 * Fonte oficial, lida em 22/12/2026 (página atualizada em 07/12/2026):
 * https://developers.mercadolivre.com.br/pt_br/autenticacao-e-autorizacao
 *
 * - Autorização (Brasil): https://auth.mercadolivre.com.br/authorization
 *   com response_type=code, client_id, redirect_uri, state,
 *   code_challenge, code_challenge_method. Sem `scope`, são pedidas todas
 *   as permissões configuradas no aplicativo.
 * - redirect_uri precisa ser idêntica à cadastrada e não pode ter partes
 *   variáveis; o contexto vai no `state`, que o Mercado Livre não valida.
 * - Token: POST https://api.mercadolibre.com/oauth/token,
 *   application/x-www-form-urlencoded. Resposta: access_token,
 *   token_type, expires_in (21600 s = 6 h), scope, user_id, refresh_token.
 * - refresh_token: uso único, só o último emitido vale, expira em 6
 *   meses; cada renovação devolve um novo.
 * - Erros: invalid_client, invalid_grant, invalid_scope, invalid_request,
 *   unsupported_grant_type, forbidden (403), local_rate_limited (429),
 *   unauthorized_client, unauthorized_application,
 *   invalid_operator_user_id (usuário colaborador).
 */
export const MERCADO_LIVRE_AUTH_URL = "https://auth.mercadolivre.com.br/authorization";
export const MERCADO_LIVRE_API_BASE = "https://api.mercadolibre.com";
/** Caminho do callback; a URL completa a cadastrar no app é NEXT_PUBLIC_SITE_URL + este caminho. */
export const MERCADO_LIVRE_CALLBACK_PATH = "/api/oauth/mercadolivre/callback";
/** Validade do refresh_token informada pela documentação (6 meses); a API não devolve a data. */
const REFRESH_TOKEN_TTL_MS = 182 * 24 * 60 * 60 * 1000;

export function buildMercadoLivreAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(MERCADO_LIVRE_AUTH_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

interface TokenResponse {
  access_token?: unknown;
  token_type?: unknown;
  expires_in?: unknown;
  scope?: unknown;
  user_id?: unknown;
  refresh_token?: unknown;
}

export interface MercadoLivreTokenResult extends ChannelTokens {
  userId: string;
}

export function classifyMercadoLivreOAuthError(status: number, body: unknown): ChannelApiErrorCode | null {
  const error = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  const message = body && typeof body === "object" ? (body as { message?: unknown }).message : undefined;
  const code = typeof error === "string" ? error : typeof message === "string" ? message : null;
  switch (code) {
    case "invalid_grant":
    case "unauthorized_client":
      return "INVALID_GRANT";
    case "invalid_client":
      return "INVALID_CLIENT";
    case "unauthorized_application":
      return "APP_BLOCKED";
    case "invalid_operator_user_id":
      return "OPERATOR_USER";
    case "local_rate_limited":
      return "RATE_LIMITED";
    default:
      return status === 429 ? "RATE_LIMITED" : null;
  }
}

function mapTokenResponse(data: TokenResponse, now = Date.now()): MercadoLivreTokenResult {
  if (typeof data.access_token !== "string" || data.access_token.length === 0) {
    throw new ChannelApiError({ channel: "mercadolivre", status: 200, code: "INVALID_RESPONSE", message: "mercadolivre: token response without access_token" });
  }
  const userId = typeof data.user_id === "number" || typeof data.user_id === "string" ? String(data.user_id) : "";
  if (!/^\d{1,20}$/.test(userId)) {
    throw new ChannelApiError({ channel: "mercadolivre", status: 200, code: "INVALID_RESPONSE", message: "mercadolivre: token response without user_id" });
  }
  const refreshToken = typeof data.refresh_token === "string" && data.refresh_token.length > 0 ? data.refresh_token : null;
  const expiresIn = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : null;
  return {
    accessToken: data.access_token,
    refreshToken,
    expiresAt: expiresIn ? new Date(now + expiresIn * 1000) : null,
    refreshExpiresAt: refreshToken ? new Date(now + REFRESH_TOKEN_TTL_MS) : null,
    userId,
  };
}

async function postToken(body: Record<string, string>, operation: string): Promise<MercadoLivreTokenResult> {
  const { data } = await channelFetchJson<TokenResponse>({
    channel: "mercadolivre",
    operation,
    url: `${MERCADO_LIVRE_API_BASE}/oauth/token`,
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
    classifyError: classifyMercadoLivreOAuthError,
    // A troca de code e a renovação não são repetidas automaticamente: o
    // code e o refresh_token são de uso único, e uma segunda tentativa
    // depois de uma resposta perdida invalidaria a credencial.
    maxAttempts: 1,
  });
  return mapTokenResponse(data ?? {});
}

export function exchangeMercadoLivreCode(params: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<MercadoLivreTokenResult> {
  return postToken(
    {
      grant_type: "authorization_code",
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      redirect_uri: params.redirectUri,
      code_verifier: params.codeVerifier,
    },
    "token exchange",
  );
}

export function refreshMercadoLivreToken(params: {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}): Promise<MercadoLivreTokenResult> {
  return postToken(
    {
      grant_type: "refresh_token",
      client_id: params.clientId,
      client_secret: params.clientSecret,
      refresh_token: params.refreshToken,
    },
    "token refresh",
  );
}

/**
 * Revoga a autorização do aplicativo na conta do vendedor
 * (DELETE /users/{user_id}/applications/{app_id}).
 * Fonte: https://developers.mercadolivre.com.br/pt_br/gerencie-seu-aplicativo
 */
export async function revokeMercadoLivreAuthorization(params: { accessToken: string; userId: string; appId: string }): Promise<void> {
  await channelFetchJson({
    channel: "mercadolivre",
    operation: "revoke authorization",
    url: `${MERCADO_LIVRE_API_BASE}/users/${encodeURIComponent(params.userId)}/applications/${encodeURIComponent(params.appId)}`,
    method: "DELETE",
    headers: { authorization: `Bearer ${params.accessToken}` },
    maxAttempts: 1,
  });
}
