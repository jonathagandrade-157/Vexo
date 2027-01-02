import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Links assinados do carrinho abandonado (K5): "retomar" (7 dias) e "não quero
 * lembretes / apagar meus dados" (30 dias, o mesmo prazo de guarda dos dados).
 *
 * Mesmo desenho de `order-access-token.ts`: `<expiração base36>.<HMAC-SHA256 base64url>`.
 * A assinatura cobre versão, finalidade, loja, carrinho registrado e expiração, então:
 *  - um link de outra loja (tenant diferente) não vale;
 *  - um link de outro carrinho não vale;
 *  - o link de "retomar" nunca serve para "apagar" (nem o contrário): a finalidade entra na assinatura;
 *  - alterar a expiração invalida;
 *  - expirado só é reconhecido como "expirado" com assinatura válida.
 * Nada do carrinho vai no link: ele só carrega a prova. Quem tem o link não lê dado nenhum por ele.
 */

export const CART_RESUME_TTL_SECONDS = 7 * 24 * 60 * 60;
export const CART_FORGET_TTL_SECONDS = 30 * 24 * 60 * 60;

export type CartLinkPurpose = "resume" | "forget";
export type CartLinkVerification = "valid" | "expired" | "invalid";

const VERSION = "v1";
const KEY_CONTEXT = "vexo:cart-resume-token:v1";
const MAX_TOKEN_LENGTH = 96;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function deriveCartResumeKey(secret: string): Buffer {
  if (secret.length < 16) throw new Error("Cart resume secret is too short.");
  return createHmac("sha256", secret).update(KEY_CONTEXT).digest();
}

function signature(key: Buffer, purpose: CartLinkPurpose, tenantId: string, recordId: string, expiresAt: number): string {
  return createHmac("sha256", key)
    .update(`${VERSION}|${purpose}|${tenantId.toLowerCase()}|${recordId.toLowerCase()}|${expiresAt}`)
    .digest("base64url");
}

export function defaultTtlSeconds(purpose: CartLinkPurpose): number {
  return purpose === "resume" ? CART_RESUME_TTL_SECONDS : CART_FORGET_TTL_SECONDS;
}

export function createCartLinkToken(input: {
  key: Buffer;
  purpose: CartLinkPurpose;
  tenantId: string;
  recordId: string;
  now?: number;
  ttlSeconds?: number;
}): string {
  if (!UUID_PATTERN.test(input.tenantId) || !UUID_PATTERN.test(input.recordId)) {
    throw new Error("Cart link token requires UUID identifiers.");
  }
  const nowSeconds = Math.floor((input.now ?? Date.now()) / 1000);
  const expiresAt = nowSeconds + (input.ttlSeconds ?? defaultTtlSeconds(input.purpose));
  return `${expiresAt.toString(36)}.${signature(input.key, input.purpose, input.tenantId, input.recordId, expiresAt)}`;
}

/** Nunca lança: entrada malformada é `invalid`, sem revelar o motivo. */
export function verifyCartLinkToken(input: {
  key: Buffer;
  purpose: CartLinkPurpose;
  tenantId: string;
  recordId: string;
  token: string | null | undefined;
  now?: number;
}): CartLinkVerification {
  const { token } = input;
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return "invalid";
  if (!UUID_PATTERN.test(input.tenantId) || !UUID_PATTERN.test(input.recordId)) return "invalid";

  const parts = token.split(".");
  if (parts.length !== 2) return "invalid";
  const [expiresPart, receivedSignature] = parts as [string, string];
  if (!/^[0-9a-z]{1,12}$/.test(expiresPart) || !/^[A-Za-z0-9_-]{43}$/.test(receivedSignature)) return "invalid";

  const expiresAt = Number.parseInt(expiresPart, 36);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) return "invalid";
  if (expiresAt.toString(36) !== expiresPart) return "invalid";

  const expected = Buffer.from(signature(input.key, input.purpose, input.tenantId, input.recordId, expiresAt));
  const received = Buffer.from(receivedSignature);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return "invalid";

  const nowSeconds = Math.floor((input.now ?? Date.now()) / 1000);
  return nowSeconds >= expiresAt ? "expired" : "valid";
}
