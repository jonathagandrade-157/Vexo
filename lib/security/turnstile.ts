/**
 * CAPTCHA (Cloudflare Turnstile) dos formulários públicos de Auth.
 *
 * Quem VERIFICA o token é o Supabase Auth (Authentication → Bot and Abuse
 * Protection), não o VEXO: as Server Actions só repassam o token em
 * `options.captchaToken`. Assim a proteção vale também para quem chama a
 * API de Auth direto com a chave pública, e o VEXO não guarda a chave
 * secreta do Turnstile nem faz uma chamada extra de verificação.
 *
 * A trava local abaixo só barra, sem nenhuma chamada de rede ou de banco,
 * o envio sem token quando o widget está ligado (site key configurada).
 * Sem `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, nada muda: o widget não aparece e
 * nenhum token é exigido ou repassado. Ordem de ativação em
 * docs/runbooks/auth-captcha.md.
 *
 * Sem `server-only`: o widget do navegador usa as mesmas constantes.
 */

/** Nome padrão do campo oculto que o próprio Turnstile cria no formulário. */
export const TURNSTILE_RESPONSE_FIELD = "cf-turnstile-response";

export const TURNSTILE_SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

export const CAPTCHA_REQUIRED_MESSAGE = "Conclua a verificação de segurança e tente novamente.";

// Tokens do Turnstile têm no máximo 2048 caracteres; acima disso nem vale
// encaminhar ao Supabase.
const MAX_TOKEN_LENGTH = 2048;

/** Acesso literal, para o Next.js embutir o valor no bundle do navegador. */
export function turnstileSiteKey(): string | undefined {
  const key = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim();
  return key ? key : undefined;
}

export type CaptchaCheck = { ok: true; captchaToken?: string } | { ok: false };

export function readCaptchaToken(formData: FormData, siteKey: string | undefined = turnstileSiteKey()): CaptchaCheck {
  if (!siteKey) return { ok: true };
  const raw = formData.get(TURNSTILE_RESPONSE_FIELD);
  if (typeof raw !== "string") return { ok: false };
  const token = raw.trim();
  if (!token || token.length > MAX_TOKEN_LENGTH) return { ok: false };
  return { ok: true, captchaToken: token };
}

/** Código que o Supabase Auth devolve quando recusa o token do CAPTCHA. */
export function isCaptchaFailure(error: { code?: string } | null | undefined): boolean {
  return error?.code === "captcha_failed";
}
