"use server";

import { headers } from "next/headers";
import { after } from "next/server";
import { redirect } from "next/navigation";

import { isOwnDomainRequest, storePagePath } from "@/features/storefront/own-domain";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { getClientIp } from "@/lib/security/rate-limit";
import { TURNSTILE_RESPONSE_FIELD } from "@/lib/security/turnstile";
import { turnstileServerConfigured, verifyTurnstileToken } from "@/lib/security/turnstile-verify";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { isBuyerOrdersEnabled } from "./availability";
import { generateLoginCode, hashLoginCode } from "./crypto";
import { maskEmail, normalizeBuyerEmail } from "./email";
import { checkCodeVerifyLimit, checkEmailHardLimit, checkEmailSoftLimit, checkIpCodeRequestLimit, resendWaitRemaining, startResendWait } from "./limits";
import { BUYER_CODE_TTL_SECONDS, BUYER_SESSION_DAYS, browserBinding, currentBrowserHash, endBuyerSession, newSessionToken, storeSession } from "./session";
import { sendBuyerLoginCode } from "./send-code";
import { BUYER_RESEND_WAIT_SECONDS, CODE_REJECTED, NEW_CODE_REQUESTED, RESEND_WAIT, type BuyerAccessState } from "./state";
import { buyerOrdersTenant } from "./store";

const CAPTCHA_ACTION = "buyer_orders";
const UNAVAILABLE = "Não deu para continuar agora. Tente de novo em alguns minutos.";
const TOO_MANY = "Muitos pedidos de código em pouco tempo. Aguarde 15 minutos e tente de novo.";

async function storeFor(slug: string) {
  if (!isBuyerOrdersEnabled()) return null;
  return buyerOrdersTenant(await resolveStorefrontTenant(slug));
}

async function clientIp(): Promise<string> {
  return getClientIp(await headers()) ?? "unknown";
}

/** "/meus-pedidos" no domínio próprio da loja; "/loja/<loja>/meus-pedidos" no endereço da VEXO. */
async function buyerOrdersPath(slug: string): Promise<string> {
  return storePagePath(slug, "/meus-pedidos", await isOwnDomainRequest(await headers(), slug));
}

/**
 * Passo 1: pede o código. A resposta é a mesma com ou sem pedidos para o
 * e-mail (não revela quem comprou na loja); o e-mail só sai quando existe
 * pedido, e depois da resposta. Ordem dos limites em ./limits.ts.
 */
export async function requestBuyerCodeAction(slug: string, _prev: BuyerAccessState, formData: FormData, resend = false): Promise<BuyerAccessState> {
  const tenant = await storeFor(slug);
  if (!tenant) return { step: "email", error: UNAVAILABLE };
  const email = normalizeBuyerEmail(formData.get("email"));
  if (!email) return { step: "email", error: "Digite o e-mail usado na compra." };
  const codeStep = { step: "code" as const, email, maskedEmail: maskEmail(email) };

  const ip = await clientIp();
  let captchaPassed = false;
  const passCaptcha = async (): Promise<BuyerAccessState | null> => {
    // Sem Turnstile configurado não há como provar que não é robô: recusa até a janela passar.
    if (!turnstileServerConfigured()) return { step: "email", email, error: TOO_MANY };
    const token = formData.get(TURNSTILE_RESPONSE_FIELD);
    const verdict = await verifyTurnstileToken(typeof token === "string" ? token : null, { remoteIp: ip === "unknown" ? null : ip, expectedAction: CAPTCHA_ACTION });
    if (verdict === "unavailable") return { step: "email", email, captcha: true, error: UNAVAILABLE };
    if (verdict === "failed") return { step: "email", email, captcha: true, error: "Conclua a verificação de segurança e tente de novo." };
    captchaPassed = true;
    return null;
  };

  const byIp = await checkIpCodeRequestLimit(ip);
  if (byIp === "unavailable") return { step: "email", email, error: UNAVAILABLE };
  if (byIp === "blocked") return { step: "email", email, error: TOO_MANY };
  if (byIp === "captcha") {
    const refused = await passCaptcha();
    if (refused) return refused;
  }

  const browserHash = await browserBinding(slug);
  const wait = await resendWaitRemaining(tenant.id, email, browserHash);
  if (wait === "unavailable") return { step: "email", email, error: UNAVAILABLE };
  if (wait > 0) return { ...codeStep, notice: RESEND_WAIT, resendIn: wait };

  const soft = await checkEmailSoftLimit(tenant.id, email);
  if (soft === "unavailable") return { step: "email", email, error: UNAVAILABLE };
  if (soft === "captcha" && !captchaPassed) {
    const refused = await passCaptcha();
    if (refused) return refused;
  }
  const hard = await checkEmailHardLimit(tenant.id, email);
  if (hard === "unavailable") return { step: "email", email, error: UNAVAILABLE };
  if (hard === "blocked") return { step: "email", email, error: TOO_MANY };

  const code = generateLoginCode();
  const supabase = createSupabaseServiceRoleClient();
  const { data: hasOrders, error } = await supabase.rpc("buyer_login_code_issue", {
    p_tenant_id: tenant.id,
    p_email: email,
    p_browser_hash: browserHash,
    p_code_hash: hashLoginCode(tenant.id, email, code),
    p_ttl_seconds: BUYER_CODE_TTL_SECONDS,
  });
  if (error) {
    console.error("[buyer-orders] failed to issue code", { code: error.code });
    return { step: "email", email, error: UNAVAILABLE };
  }
  // A espera de 60 s começa agora, com código emitido (com ou sem pedido: a resposta é a mesma).
  if (!(await startResendWait(tenant.id, email, browserHash))) console.error("[buyer-orders] failed to start resend wait");
  // Envio depois da resposta: o tempo de resposta não muda entre e-mail com e sem pedido,
  // e o Resend fora do ar não muda a tela (a falha vai só para o Sentry, sem e-mail nem código).
  if (hasOrders === true) {
    after(() => sendBuyerLoginCode({ to: email, storeName: tenant.name, code, minutes: BUYER_CODE_TTL_SECONDS / 60, tenantId: tenant.id }));
  }
  return { ...codeStep, resendIn: BUYER_RESEND_WAIT_SECONDS, ...(resend ? { notice: NEW_CODE_REQUESTED } : {}) };
}

/** Passo 2: confere o código no navegador que o pediu e abre a sessão de 30 dias. */
export async function verifyBuyerCodeAction(slug: string, _prev: BuyerAccessState, formData: FormData): Promise<BuyerAccessState> {
  const tenant = await storeFor(slug);
  if (!tenant) return { step: "email", error: UNAVAILABLE };
  const email = normalizeBuyerEmail(formData.get("email"));
  if (!email) return { step: "email", error: "Digite o e-mail usado na compra." };
  const back = { step: "code" as const, email, maskedEmail: maskEmail(email) };
  const code = String(formData.get("code") ?? "").replace(/\D/g, "");
  if (code.length !== 6) return { ...back, error: "O código tem 6 números." };

  const limit = await checkCodeVerifyLimit(await clientIp());
  if (limit === "unavailable") return { ...back, error: UNAVAILABLE };
  if (limit === "blocked") return { ...back, error: "Muitas tentativas. Aguarde 15 minutos e tente de novo." };

  const rejected = { ...back, error: CODE_REJECTED };
  const browserHash = await currentBrowserHash(slug);
  if (!browserHash) return rejected;

  const session = newSessionToken();
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase.rpc("buyer_login_code_verify", {
    p_tenant_id: tenant.id,
    p_email: email,
    p_browser_hash: browserHash,
    p_code_hash: hashLoginCode(tenant.id, email, code),
    p_session_token_hash: session.hash,
    p_session_ttl_seconds: BUYER_SESSION_DAYS * 24 * 60 * 60,
  });
  if (error) {
    console.error("[buyer-orders] failed to verify code", { code: error.code });
    return { ...back, error: UNAVAILABLE };
  }
  // invalid, expired e locked: a mesma resposta e o mesmo passo (o banco distingue só para os testes e a limpeza).
  if ((data as { status?: string } | null)?.status !== "ok") return rejected;

  await storeSession(slug, session.token);
  redirect(await buyerOrdersPath(slug));
}

/**
 * Um só formulário: `verify` confere o código; `resend` pede outro (com aviso);
 * `change-email` volta ao passo do e-mail sem tocar no servidor; o resto pede um código.
 */
export async function buyerAccessAction(slug: string, prev: BuyerAccessState, formData: FormData): Promise<BuyerAccessState> {
  const intent = formData.get("intent");
  if (intent === "verify") return verifyBuyerCodeAction(slug, prev, formData);
  if (intent === "change-email") return { step: "email", email: normalizeBuyerEmail(formData.get("email")) ?? undefined };
  return requestBuyerCodeAction(slug, prev, formData, intent === "resend");
}

export async function signOutBuyerAction(slug: string): Promise<void> {
  const tenant = buyerOrdersTenant(await resolveStorefrontTenant(slug));
  if (tenant) await endBuyerSession(slug, tenant.id);
  redirect(await buyerOrdersPath(slug));
}
