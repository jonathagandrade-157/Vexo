import type { CookieOptions } from "@supabase/ssr";

/**
 * O Next não deixa gravar cookie enquanto um Server Component renderiza (só em Server Action e Route Handler). O cliente do
 * Supabase, porém, chama `setAll` sozinho quando descobre no servidor que a sessão deixou de valer (`_removeSession` →
 * `SIGNED_OUT`), inclusive no meio de uma renderização. Quem renova e limpa os cookies de verdade é o `proxy.ts`; na renderização
 * o `setAll` não tem o que fazer, e deixar o erro subir só enche o log do servidor (visto no CI: "Cookies can only be modified…").
 *
 * Só esse erro é engolido, e só aqui: em Server Action e Route Handler o `set` não lança, então nada é escondido; qualquer outro
 * erro continua subindo.
 */
const RENDER_COOKIE_WRITE = /Cookies can only be modified in a Server Action or Route Handler/;

export function isRenderCookieWriteError(error: unknown): boolean {
  return error instanceof Error && RENDER_COOKIE_WRITE.test(error.message);
}

export type CookieToSet = { name: string; value: string; options?: CookieOptions };
type CookieStoreLike = { set: (name: string, value: string, options?: CookieOptions) => unknown };

export function writeCookiesUnlessRendering(store: CookieStoreLike, cookiesToSet: CookieToSet[]): void {
  for (const { name, value, options } of cookiesToSet) {
    try {
      store.set(name, value, options);
    } catch (error) {
      if (!isRenderCookieWriteError(error)) throw error;
    }
  }
}
