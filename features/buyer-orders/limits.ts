import "server-only";

import { isDisposableBrowserLab } from "@/features/auth/rate-limit";
import { checkRateLimit, cooldownRemaining, startCooldown } from "@/lib/security/rate-limit";

import { rateLimitKey } from "./crypto";

/**
 * Limites do "Meus pedidos" (contadores no Postgres, chaves com HMAC: nem
 * e-mail nem IP ficam em claro). Pedir código, nesta ordem:
 *
 * 1. IP: até 10 pedidos em 15 minutos sem verificação, depois só com o
 *    Turnstile; teto de 30 por hora. Recusado aqui, para aqui: nada do
 *    e-mail é contado, então um IP barrado não gasta a cota de ninguém.
 * 2. Espera de 60 s entre códigos do mesmo navegador para o mesmo e-mail:
 *    só lida aqui. Ela começa quando o código é emitido (startResendWait),
 *    então um pedido recusado depois daqui (Turnstile, cota, banco) não faz
 *    ninguém esperar por um código que não existe.
 * 3. E-mail, limite suave: até 3 em 15 minutos sem verificação; depois, só
 *    com o Turnstile.
 * 4. E-mail, tetos de 10 por hora e 20 por dia: contados só depois do
 *    suave liberado ou do Turnstile resolvido. Quem é barrado no Turnstile
 *    não gasta o teto do e-mail de outra pessoa.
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

const resendWaitKey = (tenantId: string, email: string, browserHash: string) => `buyer:code:cooldown:${rateLimitKey(`${tenantId}\n${email}\n${browserHash}`)}`;

/** Passo 2: segundos até este navegador poder pedir outro código para este e-mail (0 = pode). Só lê. */
export async function resendWaitRemaining(tenantId: string, email: string, browserHash: string): Promise<number | "unavailable"> {
  const remaining = await cooldownRemaining(resendWaitKey(tenantId, email, browserHash), BUYER_LIMITS.resendWait.windowSeconds);
  return remaining === null ? "unavailable" : remaining;
}

/** Depois de emitir o código: a espera de 60 s começa agora. */
export async function startResendWait(tenantId: string, email: string, browserHash: string): Promise<boolean> {
  return startCooldown(resendWaitKey(tenantId, email, browserHash));
}

const emailKeyFor = (tenantId: string, email: string) => rateLimitKey(`${tenantId}\n${email}`);

/** Passo 3: limite suave do e-mail nesta loja. */
export async function checkEmailSoftLimit(tenantId: string, email: string): Promise<"ok" | "captcha" | "unavailable"> {
  const soft = await checkRateLimit(`buyer:code:email:${emailKeyFor(tenantId, email)}`, BUYER_LIMITS.requestSoftEmail.windowSeconds, BUYER_LIMITS.requestSoftEmail.max);
  if (!soft) return "unavailable";
  return soft.allowed ? "ok" : "captcha";
}

/** Passo 4: tetos do e-mail (hora e dia), só depois do suave liberado ou do Turnstile resolvido. */
export async function checkEmailHardLimit(tenantId: string, email: string): Promise<"ok" | "blocked" | "unavailable"> {
  const emailKey = emailKeyFor(tenantId, email);
  const [hour, day] = await Promise.all([
    checkRateLimit(`buyer:code:email:hour:${emailKey}`, BUYER_LIMITS.requestHardEmail.windowSeconds, BUYER_LIMITS.requestHardEmail.max),
    checkRateLimit(`buyer:code:email:day:${emailKey}`, BUYER_LIMITS.requestDailyEmail.windowSeconds, BUYER_LIMITS.requestDailyEmail.max),
  ]);
  if (!hour || !day) return "unavailable";
  return hour.allowed && day.allowed ? "ok" : "blocked";
}

export async function checkCodeVerifyLimit(ip: string): Promise<"ok" | "blocked" | "unavailable"> {
  if (isDisposableBrowserLab()) return "ok";
  const result = await checkRateLimit(`buyer:verify:ip:${rateLimitKey(ip)}`, BUYER_LIMITS.verifyIp.windowSeconds, BUYER_LIMITS.verifyIp.max);
  if (!result) return "unavailable";
  return result.allowed ? "ok" : "blocked";
}
