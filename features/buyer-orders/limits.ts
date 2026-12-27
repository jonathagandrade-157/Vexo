import "server-only";

import { isDisposableBrowserLab } from "@/features/auth/rate-limit";
import { checkRateLimit } from "@/lib/security/rate-limit";

import { rateLimitKey } from "./crypto";

/**
 * Limites do "Meus pedidos" (contadores no Postgres, chaves com HMAC: nem
 * e-mail nem IP ficam em claro). Pedir código: o IP é conferido ANTES do
 * e-mail, e um IP recusado não gasta a cota do e-mail de ninguém. Até 3
 * pedidos por IP ou por e-mail em 15 minutos sem verificação; depois, só
 * com o Turnstile resolvido (sem Turnstile configurado, recusa até a janela
 * passar). Tetos que valem sempre: IP 30/h; e-mail 10/h e 20/dia. Com 5
 * tentativas por código, isso limita os palpites a 100 por e-mail por dia
 * (conta na migration 20261227110000). Validar código: 20 tentativas por IP
 * em 15 minutos. Limiter fora do ar: recusa.
 */
export const BUYER_LIMITS = {
  requestSoft: { windowSeconds: 15 * 60, max: 3 },
  requestHardIp: { windowSeconds: 60 * 60, max: 30 },
  requestHardEmail: { windowSeconds: 60 * 60, max: 10 },
  requestDailyEmail: { windowSeconds: 24 * 60 * 60, max: 20 },
  verifyIp: { windowSeconds: 15 * 60, max: 20 },
} as const;

export type RequestLimitVerdict = "ok" | "captcha" | "blocked" | "unavailable";

const PASS = { allowed: true, retryAfterSeconds: 0 };

export async function checkCodeRequestLimits(tenantId: string, email: string, ip: string): Promise<RequestLimitVerdict> {
  const ipKey = rateLimitKey(ip);
  const lab = isDisposableBrowserLab();
  const [softIp, hardIp] = lab
    ? [PASS, PASS]
    : await Promise.all([
        checkRateLimit(`buyer:code:ip:${ipKey}`, BUYER_LIMITS.requestSoft.windowSeconds, BUYER_LIMITS.requestSoft.max),
        checkRateLimit(`buyer:code:ip:hour:${ipKey}`, BUYER_LIMITS.requestHardIp.windowSeconds, BUYER_LIMITS.requestHardIp.max),
      ]);
  if (!softIp || !hardIp) return "unavailable";
  if (!hardIp.allowed) return "blocked";

  const emailKey = rateLimitKey(`${tenantId}\n${email}`);
  const [softEmail, hardEmail, dailyEmail] = await Promise.all([
    checkRateLimit(`buyer:code:email:${emailKey}`, BUYER_LIMITS.requestSoft.windowSeconds, BUYER_LIMITS.requestSoft.max),
    checkRateLimit(`buyer:code:email:hour:${emailKey}`, BUYER_LIMITS.requestHardEmail.windowSeconds, BUYER_LIMITS.requestHardEmail.max),
    checkRateLimit(`buyer:code:email:day:${emailKey}`, BUYER_LIMITS.requestDailyEmail.windowSeconds, BUYER_LIMITS.requestDailyEmail.max),
  ]);
  if (!softEmail || !hardEmail || !dailyEmail) return "unavailable";
  if (!hardEmail.allowed || !dailyEmail.allowed) return "blocked";
  if (!softEmail.allowed || !softIp.allowed) return "captcha";
  return "ok";
}

export async function checkCodeVerifyLimit(ip: string): Promise<"ok" | "blocked" | "unavailable"> {
  if (isDisposableBrowserLab()) return "ok";
  const result = await checkRateLimit(`buyer:verify:ip:${rateLimitKey(ip)}`, BUYER_LIMITS.verifyIp.windowSeconds, BUYER_LIMITS.verifyIp.max);
  if (!result) return "unavailable";
  return result.allowed ? "ok" : "blocked";
}
