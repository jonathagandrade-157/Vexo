import "server-only";

import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";

import { getPublicEnv, getServerEnv } from "@/lib/env";

import { writeCookiesUnlessRendering } from "./cookie-writes";

/**
 * Server-side Supabase client for Server Components / Server Actions /
 * Route Handlers. Uses the `anon` key + the caller's session cookies, so
 * every query it makes is still subject to RLS (architecture §6) — this is
 * NOT a service-role client.
 *
 * Not called anywhere yet in the Foundation stage; wired up starting with
 * auth (Stage 3).
 */
export async function createSupabaseServerClient() {
  const { NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY } =
    getPublicEnv();
  const cookieStore = await cookies();

  return createServerClient(
    NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          // Em Server Action e Route Handler grava; durante a renderização de um Server Component o Next não permite, e quem
          // renova a sessão é o proxy.ts (ver lib/supabase/cookie-writes.ts: só esse erro é engolido, qualquer outro sobe).
          writeCookiesUnlessRendering(cookieStore, cookiesToSet);
        },
      },
    },
  );
}

/**
 * Etapa 6 — cliente público (anon key, sem cookies) para páginas que
 * qualquer visitante não autenticado pode ver (storefront). Diferente de
 * `createSupabaseServerClient()` de propósito: aquele lê `cookies()`, o
 * que faz o Next.js tratar a rota inteira como dinâmica (nunca
 * cacheável) mesmo quando o visitante não tem sessão nenhuma — o
 * storefront não precisa saber quem está olhando, então usar este
 * cliente é o que permite `export const revalidate = 60` funcionar de
 * verdade na rota (arquitetura §17 Etapa 6).
 *
 * Continua sujeito a RLS como qualquer chamada com a anon key — não
 * bypassa nada; só não carrega sessão.
 */
export function createSupabasePublicClient() {
  const { NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY } = getPublicEnv();
  return createClient(NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

/**
 * Service-role client — bypasses RLS entirely (architecture §3.4.1). Only
 * ever call this from the narrow, explicitly-justified server-side paths
 * documented there (checkout order creation, payment webhook processing).
 * Never imported by a Client Component; `getServerEnv()` also guards
 * against that at runtime.
 */
export function createSupabaseServiceRoleClient() {
  const { NEXT_PUBLIC_SUPABASE_URL } = getPublicEnv();
  const { SUPABASE_SERVICE_ROLE_KEY } = getServerEnv();

  // Administrative access must use the base client, never the SSR client:
  // an SSR user session can replace Authorization and unexpectedly restore
  // RLS. This also supports the modern opaque `sb_secret_*` key, which is
  // server-only and must not be treated as a user JWT.
  return createClient(NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}
