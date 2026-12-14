/**
 * CSP em modo Report-Only (D15-S.3.2). A justificativa de cada diretiva está
 * no comentário de `headers()` em next.config.ts; aqui fica só a montagem,
 * separada para poder ser testada sem carregar a configuração do Next.js.
 */

/**
 * Origem de ingestão do Sentry derivada do DSN público (o mesmo que o SDK do
 * navegador usa para enviar eventos). Só o host exato entra em connect-src:
 * nada de curinga, nem a chave pública que vai antes do `@` no DSN. DSN
 * ausente, inválido, sem HTTPS ou fora de sentry.io não libera nada.
 */
export function sentryIngestOrigin(dsn: string | undefined): string | undefined {
  const value = dsn?.trim();
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return undefined;
    if (url.hostname !== "sentry.io" && !url.hostname.endsWith(".sentry.io")) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function buildCspReportOnly(env: Record<string, string | undefined> = process.env): string {
  const isDev = env.NODE_ENV === "development";
  const sentry = sentryIngestOrigin(env.NEXT_PUBLIC_SENTRY_DSN);
  const csp = `
    default-src 'self';
    base-uri 'self';
    form-action 'self';
    object-src 'none';
    frame-ancestors 'self';
    script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://challenges.cloudflare.com;
    style-src 'self' 'unsafe-inline';
    img-src 'self' blob:;
    font-src 'self';
    connect-src 'self' https://*.supabase.co${sentry ? ` ${sentry}` : ""}${isDev ? " http://127.0.0.1:54321 http://localhost:54321" : ""};
    frame-src 'self' https://challenges.cloudflare.com;
  `;
  return csp.replace(/\s{2,}/g, " ").trim();
}
