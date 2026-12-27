import "server-only";

import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

import { getServerEnv } from "@/lib/env";

/**
 * JON-222 "Meus pedidos": nada que dê acesso fica gravado em claro.
 * - Código de 6 dígitos: HMAC-SHA256 com chave própria (derivada do segredo do servidor) sobre loja, e-mail e código.
 * - Navegador: valor aleatório num cookie httpOnly curto; no banco, só o SHA-256.
 * - Sessão: segredo aleatório de 32 bytes no cookie; no banco, só o SHA-256.
 */
const CODE_KEY_CONTEXT = "vexo:buyer-login-code:v1";
const RATE_KEY_CONTEXT = "vexo:buyer-orders-rate-limit:v1";

function derivedKey(context: string): Buffer {
  const env = getServerEnv();
  return createHmac("sha256", env.ORDER_ACCESS_SECRET ?? env.TRIAL_HASH_SECRET).update(context).digest();
}

export function generateLoginCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function hashLoginCode(tenantId: string, email: string, code: string): string {
  return createHmac("sha256", derivedKey(CODE_KEY_CONTEXT)).update(`${tenantId}\n${email}\n${code}`).digest("hex");
}

export function newRandomSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Comparação em tempo constante de dois hashes hex. */
export function sameHex(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

/** Chave do limitador para e-mail e IP: nenhum dos dois em claro na tabela de contadores. */
export function rateLimitKey(value: string): string {
  return createHmac("sha256", derivedKey(RATE_KEY_CONTEXT)).update(value).digest("base64url");
}
