/**
 * Seleção das chaves Supabase durante a migração legada -> moderna.
 *
 * Módulo puro, sem dependências: é importado tanto por `lib/env.ts`
 * (servidor) quanto por `lib/supabase/client.ts` (navegador) e por
 * `next.config.ts` (build). Nunca registra nem devolve valores em
 * mensagens de erro — só nomes de variáveis.
 */

/**
 * Devolve a primeira chave realmente configurada, sem espaços nas pontas.
 *
 * Uma variável moderna presente mas vazia (ou só com espaços/quebra de
 * linha, comum em cópia para o painel da Vercel) é tratada como ausente e
 * não bloqueia o fallback para a chave legada. Com `??` puro, a string
 * vazia vencia e o cliente era criado sem chave.
 */
export function pickConfiguredKey(
  modern: string | undefined,
  legacy: string | undefined,
): string | undefined {
  for (const candidate of [modern, legacy]) {
    const value = candidate?.trim();
    if (value) return value;
  }
  return undefined;
}

function isServiceRoleJwt(value: string): boolean {
  const [header, body, signature, ...rest] = value.split(".");
  if (!header?.startsWith("eyJ") || !body || !signature || rest.length > 0) return false;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { role?: unknown };
    return payload.role === "service_role";
  } catch {
    return false;
  }
}

/**
 * Falha o build quando uma chave privilegiada foi colocada num nome
 * `NEXT_PUBLIC_*`. Esses valores são embutidos no JavaScript enviado ao
 * navegador; trocar os nomes por engano durante a rotação publicaria a
 * chave secreta. A mensagem cita só o nome da variável.
 */
export function assertNoPrivilegedKeyInPublicEnv(
  env: Record<string, string | undefined> = process.env,
): void {
  const offending = Object.keys(env)
    .filter((name) => name.startsWith("NEXT_PUBLIC_"))
    .filter((name) => {
      const value = env[name]?.trim();
      return Boolean(value) && (value!.startsWith("sb_secret_") || isServiceRoleJwt(value!));
    })
    .sort();
  if (offending.length > 0) {
    throw new Error(
      `Chave Supabase privilegiada em variável pública (${offending.join(", ")}). ` +
        "Use SUPABASE_SECRET_KEY, sem o prefixo NEXT_PUBLIC_, e gere um novo build.",
    );
  }
}
