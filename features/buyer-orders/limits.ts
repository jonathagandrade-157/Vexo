import "server-only";

import { isDisposableBrowserLab } from "@/features/auth/rate-limit";
import { checkRateLimit } from "@/lib/security/rate-limit";

import { rateLimitKey } from "./crypto";

/**
 * Limites do "Meus pedidos" (contadores no Postgres, chaves com HMAC: nem
 * e-mail nem IP ficam em claro). Pedir código, nesta ordem:
 *
 * 1. IP: até 10 pedidos em 15 minutos sem verificação, depois só com o
 *    Turnstile; teto de 30 por hora. Recusado aqui, para aqui: nada do
 *    e-mail é contado, então um IP barrado não gasta a cota de ninguém.
 * 2. Espera de 60 s entre pedidos do mesmo navegador para o mesmo e-mail
 *    (não conta na cota do e-mail).
 * 3. E-mail (só depois do IP liberado ou do Turnstile resolvido): até 3 em
 *    15 minutos sem verificação; tetos de 10 por hora e 20 por dia.
 *
 * Sem Turnstile configurado (TURNSTILE_SECRET_KEY ou a site key ausentes),
 * passar do limite suave recusa até a janela passar. Com 5 tentativas por
 * código, os tetos limitam os palpites a 100 por e-mail por dia (conta na
 * migration 20261227110000). Validar código: 20 tentativas por IP em 15
 * minutos. Limiter fora do ar: recusa.
 */
export const BUYER_LIMITS = {
  requestSoftIp: { windowSeconds: 15 * 60, max: 10 },
  requestSoftEmail: { windowSeconds: 15 * 60, max: 3 },
  requestHardIp: { windowSeconds: 60 * 60, max: 30 },
  requestHardEmail: { windowSeconds: 60 * 60, max: 10 },
  requestDailyEmail: { windowSeconds: 24 * 60 * 60, max: 20 },
  resendWait: { windowSeconds: 60, max: 1 },
  verifyIp: { windowSeconds: 15 * 60, max: 20 },
} as const;

export type RequestLimitVerdict = "ok" | "captcha" | "blocked" | "unavailable";

/** Passo 1: só o IP. O laboratório de navegador (todos os testes em 127.0.0.1) dispensa. */
export async function checkIpCodeRequestLimit(ip: string): Promise<RequestLimitVerdict> {
  if (isDisposableBrowserLab()) return "ok";
  const ipKey = rateLimitKey(ip);
  const [soft, hard] = await Promise.all([
    checkRateLimit(`buyer:code:ip:${ipKey}`, BUYER_LIMITS.requestSoftIp.windowSeconds, BUYER_LIMITS.requestSoftIp.max),
    checkRateLimit(`buyer:code:ip:hour:${ipKey}`, BUYER_LIMITS.requestHardIp.windowSeconds, BUYER_LIMITS.requestHardIp.max),
  ]);
  if (!soft || !hard) return "unavailable";
  if (!hard.allowed) return "blocked";
  return soft.allowed ? "ok" : "captcha";
}

/** Passo 2: o mesmo navegador pediu código para este e-mail há menos de 60 s. */
export async function checkResendWait(tenantId: string, email: string, browserHash: string): Promise<"ok" | "wait" | "unavailable"> {
  const key = rateLimitKey(`${tenantId}\n${email}\n${browserHash}`);
  const result = await checkRateLimit(`buyer:code:wait:${key}`, BUYER_LIMITS.resendWait.windowSeconds, BUYER_LIMITS.resendWait.max);
  if (!result) return "unavailable";
  return result.allowed ? "ok" : "wait";
}

/** Passo 3: cotas do e-mail nesta loja. */
export async function checkEmailCodeRequestLimit(tenantId: string, email: string): Promise<RequestLimitVerdict> {
  const emailKey = rateLimitKey(`${tenantId}\n${email}`);
  const [soft, hour, day] = await Promise.all([
    checkRateLimit(`buyer:code:email:${emailKey}`, BUYER_LIMITS.requestSoftEmail.windowSeconds, BUYER_LIMITS.requestSoftEmail.max),
    checkRateLimit(`buyer:code:email:hour:${emailKey}`, BUYER_LIMITS.requestHardEmail.windowSeconds, BUYER_LIMITS.requestHardEmail.max),
    checkRateLimit(`buyer:code:email:day:${emailKey}`, BUYER_LIMITS.requestDailyEmail.windowSeconds, BUYER_LIMITS.requestDailyEmail.max),
  ]);
  if (!soft || !hour || !day) return "unavailable";
  if (!hour.allowed || !day.allowed) return "blocked";
  return soft.allowed ? "ok" : "captcha";
}

export async function checkCodeVerifyLimit(ip: string): Promise<"ok" | "blocked" | "unavailable"> {
  if (isDisposableBrowserLab()) return "ok";
  const result = await checkRateLimit(`buyer:verify:ip:${rateLimitKey(ip)}`, BUYER_LIMITS.verifyIp.windowSeconds, BUYER_LIMITS.verifyIp.max);
  if (!result) return "unavailable";
  return result.allowed ? "ok" : "blocked";
}
