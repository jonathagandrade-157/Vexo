import "server-only";

import { isDisposableBrowserLab } from "@/features/auth/rate-limit";
import { checkRateLimit } from "@/lib/security/rate-limit";

import { rateLimitKey } from "./crypto";

/**
 * Limites do "Meus pedidos" (contadores no Postgres, chaves com HMAC: nem
 * e-mail nem IP ficam em claro). Pedir código: até 3 por e-mail ou por IP em
 * 15 minutos sem verificação; depois disso, só com o Turnstile resolvido
 * (sem Turnstile configurado, recusa até a janela passar). Teto por e-mail
 * (10/h) e por IP (30/h) vale sempre. Validar código: 20 tentativas por IP
 * em 15 minutos, além das 5 por código no banco. Limiter fora do ar: recusa.
 */
export const BUYER_LIMITS = {
  requestSoft: { windowSeconds: 15 * 60, max: 3 },
  requestHardEmail: { windowSeconds: 60 * 60, max: 10 },
  requestHardIp: { windowSeconds: 60 * 60, max: 30 },
  verifyIp: { windowSeconds: 15 * 60, max: 20 },
} as const;

export type RequestLimitVerdict = "ok" | "captcha" | "blocked" | "unavailable";

export async function checkCodeRequestLimits(tenantId: string, email: string, ip: string): Promise<RequestLimitVerdict> {
  const emailKey = rateLimitKey(`${tenantId}\n${email}`);
  const ipKey = rateLimitKey(ip);
  const lab = isDisposableBrowserLab();
  const [softEmail, hardEmail, softIp, hardIp] = await Promise.all([
    checkRateLimit(`buyer:code:email:${emailKey}`, BUYER_LIMITS.requestSoft.windowSeconds, BUYER_LIMITS.requestSoft.max),
    checkRateLimit(`buyer:code:email:hour:${emailKey}`, BUYER_LIMITS.requestHardEmail.windowSeconds, BUYER_LIMITS.requestHardEmail.max),
    lab ? Promise.resolve({ allowed: true, retryAfterSeconds: 0 }) : checkRateLimit(`buyer:code:ip:${ipKey}`, BUYER_LIMITS.requestSoft.windowSeconds, BUYER_LIMITS.requestSoft.max),
    lab ? Promise.resolve({ allowed: true, retryAfterSeconds: 0 }) : checkRateLimit(`buyer:code:ip:hour:${ipKey}`, BUYER_LIMITS.requestHardIp.windowSeconds, BUYER_LIMITS.requestHardIp.max),
  ]);
  if (!softEmail || !hardEmail || !softIp || !hardIp) return "unavailable";
  if (!hardEmail.allowed || !hardIp.allowed) return "blocked";
  if (!softEmail.allowed || !softIp.allowed) return "captcha";
  return "ok";
}

export async function checkCodeVerifyLimit(ip: string): Promise<"ok" | "blocked" | "unavailable"> {
  if (isDisposableBrowserLab()) return "ok";
  const result = await checkRateLimit(`buyer:verify:ip:${rateLimitKey(ip)}`, BUYER_LIMITS.verifyIp.windowSeconds, BUYER_LIMITS.verifyIp.max);
  if (!result) return "unavailable";
  return result.allowed ? "ok" : "blocked";
}
