import "server-only";

/**
 * Verificação do Turnstile feita pelo próprio VEXO (só onde o Supabase Auth
 * não está no meio, como o "Meus pedidos" do comprador). Precisa de
 * `TURNSTILE_SECRET_KEY` (secreta, só no servidor) além da site key pública.
 * Sem as duas, `turnstileServerConfigured()` é falso e quem chama decide o
 * que fazer (no "Meus pedidos": recusar depois do limite, nunca liberar).
 */
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_TOKEN_LENGTH = 2048;

export function turnstileServerConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.TURNSTILE_SECRET_KEY?.trim() && env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim());
}

export type TurnstileVerdict = "ok" | "failed" | "unavailable";

export async function verifyTurnstileToken(
  token: string | null | undefined,
  options: { remoteIp?: string | null; expectedAction: string; fetchImpl?: typeof fetch; secret?: string },
): Promise<TurnstileVerdict> {
  const secret = options.secret ?? process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return "unavailable";
  const response = token?.trim();
  if (!response || response.length > MAX_TOKEN_LENGTH) return "failed";

  const body = new URLSearchParams({ secret, response });
  if (options.remoteIp) body.set("remoteip", options.remoteIp);
  try {
    const result = await (options.fetchImpl ?? fetch)(SITEVERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(8000),
    });
    if (!result.ok) return "unavailable";
    const data = (await result.json()) as { success?: boolean; action?: string; "error-codes"?: string[] };
    if (data.success === true) return data.action === options.expectedAction ? "ok" : "failed";
    const codes = data["error-codes"] ?? [];
    return codes.some((code) => code === "internal-error" || code.includes("secret")) ? "unavailable" : "failed";
  } catch {
    return "unavailable";
  }
}
