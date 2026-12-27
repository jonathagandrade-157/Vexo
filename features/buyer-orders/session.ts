import "server-only";

import { cookies } from "next/headers";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { newRandomSecret, sha256Hex } from "./crypto";

/**
 * Cookies do "Meus pedidos", um par por loja (mesmo padrão do carrinho):
 * - navegador: amarra o código ao navegador que o pediu; 15 minutos;
 * - sessão: segredo aleatório; no banco só o SHA-256; 30 dias, sem renovação.
 * Os dois são httpOnly, SameSite=Lax e Secure fora do ambiente local.
 */
export const BUYER_SESSION_DAYS = 30;
export const BUYER_CODE_TTL_SECONDS = 10 * 60;
const BROWSER_COOKIE_SECONDS = 15 * 60;

const browserCookie = (slug: string) => `vexo_buyer_browser_${slug}`;
const sessionCookie = (slug: string) => `vexo_buyer_session_${slug}`;
const secure = () => process.env.NODE_ENV === "production";

/**
 * Amarra o pedido de código a este navegador. Reaproveita o cookie que já
 * existe (só renova o prazo): pedir de novo no mesmo navegador troca o
 * código desse navegador, em vez de deixar outro código valendo ao lado.
 */
export async function browserBinding(slug: string): Promise<string> {
  const jar = await cookies();
  const existing = jar.get(browserCookie(slug))?.value;
  const value = existing && /^[A-Za-z0-9_-]{43}$/.test(existing) ? existing : newRandomSecret();
  jar.set(browserCookie(slug), value, { httpOnly: true, sameSite: "lax", secure: secure(), path: "/", maxAge: BROWSER_COOKIE_SECONDS });
  return sha256Hex(value);
}

export async function currentBrowserHash(slug: string): Promise<string | null> {
  const value = (await cookies()).get(browserCookie(slug))?.value;
  return value ? sha256Hex(value) : null;
}

/** Cria o segredo da sessão; o cookie só é gravado depois que o banco aceitar o código. */
export function newSessionToken(): { token: string; hash: string } {
  const token = newRandomSecret();
  return { token, hash: sha256Hex(token) };
}

export async function storeSession(slug: string, token: string): Promise<void> {
  const jar = await cookies();
  jar.set(sessionCookie(slug), token, { httpOnly: true, sameSite: "lax", secure: secure(), path: "/", maxAge: BUYER_SESSION_DAYS * 24 * 60 * 60 });
  jar.delete(browserCookie(slug));
}

export interface BuyerSession {
  id: string;
  email: string;
}

/** Sessão válida (não vencida, não encerrada) desta loja, ou null. */
export async function readBuyerSession(slug: string, tenantId: string): Promise<BuyerSession | null> {
  const token = (await cookies()).get(sessionCookie(slug))?.value;
  if (!token || token.length > 128) return null;
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase
    .from("buyer_sessions")
    .select("id, email, expires_at, revoked_at")
    .eq("tenant_id", tenantId)
    .eq("token_hash", sha256Hex(token))
    .maybeSingle();
  if (error) {
    console.error("[buyer-orders] failed to read session", { code: error.code });
    return null;
  }
  if (!data || data.revoked_at !== null || new Date(data.expires_at as string).getTime() <= Date.now()) return null;
  return { id: data.id as string, email: data.email as string };
}

export async function endBuyerSession(slug: string, tenantId: string): Promise<void> {
  const jar = await cookies();
  const token = jar.get(sessionCookie(slug))?.value;
  jar.delete(sessionCookie(slug));
  if (!token || token.length > 128) return;
  const supabase = createSupabaseServiceRoleClient();
  const { error } = await supabase
    .from("buyer_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("token_hash", sha256Hex(token))
    .is("revoked_at", null);
  if (error) console.error("[buyer-orders] failed to end session", { code: error.code });
}
