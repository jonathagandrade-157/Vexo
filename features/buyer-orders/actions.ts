"use server";

import { headers } from "next/headers";
import { after } from "next/server";
import { redirect } from "next/navigation";

import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { getClientIp } from "@/lib/security/rate-limit";
import { TURNSTILE_RESPONSE_FIELD } from "@/lib/security/turnstile";
import { turnstileServerConfigured, verifyTurnstileToken } from "@/lib/security/turnstile-verify";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { isBuyerOrdersEnabled } from "./availability";
import { generateLoginCode, hashLoginCode } from "./crypto";
import { maskEmail, normalizeBuyerEmail } from "./email";
import { checkCodeRequestLimits, checkCodeVerifyLimit } from "./limits";
import { BUYER_CODE_TTL_SECONDS, BUYER_SESSION_DAYS, currentBrowserHash, endBuyerSession, newBrowserBinding, newSessionToken, storeSession } from "./session";
import { sendBuyerLoginCode } from "./send-code";
import type { BuyerAccessState } from "./state";

const CAPTCHA_ACTION = "buyer_orders";
const UNAVAILABLE = "Não deu para continuar agora. Tente de novo em alguns minutos.";
const TOO_MANY = "Muitos pedidos de código em pouco tempo. Aguarde 15 minutos e tente de novo.";
/**
 * Mesma frase, mesmo passo e mesma resposta para código errado, vencido, travado ou pedido em outro navegador,
 * e para e-mail com ou sem pedido: a tela nunca revela quem é cliente da loja nem quantas tentativas restam.
 */
export const CODE_REJECTED = "Código incorreto ou vencido. Peça um novo.";

async function storeFor(slug: string) {
  if (!isBuyerOrdersEnabled()) return null;
  const resolution = await resolveStorefrontTenant(slug);
  return resolution.status === "ready" ? resolution.tenant : null;
}

async function clientIp(): Promise<string> {
  return getClientIp(await headers()) ?? "unknown";
}

/**
 * Passo 1: pede o código. A resposta é a mesma com ou sem pedidos para o
 * e-mail (não revela quem comprou na loja); o e-mail só sai quando existe
 * pedido. Depois de 3 pedidos em 15 minutos, só com o Turnstile resolvido.
 */
export async function requestBuyerCodeAction(slug: string, _prev: BuyerAccessState, formData: FormData): Promise<BuyerAccessState> {
  const tenant = await storeFor(slug);
  if (!tenant) return { step: "email", error: UNAVAILABLE };
  const email = normalizeBuyerEmail(formData.get("email"));
  if (!email) return { step: "email", error: "Digite o e-mail usado na compra." };

  const ip = await clientIp();
  const limit = await checkCodeRequestLimits(tenant.id, email, ip);
  if (limit === "unavailable") return { step: "email", email, error: UNAVAILABLE };
  if (limit === "blocked") return { step: "email", email, error: TOO_MANY };
  if (limit === "captcha") {
    if (!turnstileServerConfigured()) return { step: "email", email, error: TOO_MANY };
    const token = formData.get(TURNSTILE_RESPONSE_FIELD);
    const verdict = await verifyTurnstileToken(typeof token === "string" ? token : null, { remoteIp: ip === "unknown" ? null : ip, expectedAction: CAPTCHA_ACTION });
    if (verdict === "unavailable") return { step: "email", email, captcha: true, error: UNAVAILABLE };
    if (verdict === "failed") return { step: "email", email, captcha: true, error: "Conclua a verificação de segurança e tente de novo." };
  }

  const code = generateLoginCode();
  const browserHash = await newBrowserBinding(slug);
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
  // Envio depois da resposta: o tempo de resposta não muda entre e-mail com e sem pedido.
  if (hasOrders === true) {
    after(() => sendBuyerLoginCode({ to: email, storeName: tenant.name, code, minutes: BUYER_CODE_TTL_SECONDS / 60, tenantId: tenant.id }));
  }
  return { step: "code", email, maskedEmail: maskEmail(email) };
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
  // invalid, expired e locked: a mesma resposta (o banco distingue só para os testes e a limpeza).
  if ((data as { status?: string } | null)?.status !== "ok") return rejected;

  await storeSession(slug, session.token);
  redirect(`/loja/${slug}/meus-pedidos`);
}

/** Um só formulário: `intent=verify` confere o código; qualquer outro valor pede um código (novo). */
export async function buyerAccessAction(slug: string, prev: BuyerAccessState, formData: FormData): Promise<BuyerAccessState> {
  return formData.get("intent") === "verify" ? verifyBuyerCodeAction(slug, prev, formData) : requestBuyerCodeAction(slug, prev, formData);
}

export async function signOutBuyerAction(slug: string): Promise<void> {
  const resolution = await resolveStorefrontTenant(slug);
  if (resolution.status === "ready" || resolution.status === "billing_blocked") await endBuyerSession(slug, resolution.tenant.id);
  redirect(`/loja/${slug}/meus-pedidos`);
}
