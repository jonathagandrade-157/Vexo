/**
 * Rota POST autenticada por cookie (fora de Server Action, que o Next já protege): só aceita quando o navegador diz
 * que a origem da requisição é o próprio site. Server Actions comparam `Origin` com o host; rotas não ganham isso de
 * graça, então a checagem é explícita. Sem `Origin` (clientes que não são navegador) não passa.
 */
export function isSameOriginRequest(headers: { get(name: string): string | null }): boolean {
  const origin = headers.get("origin");
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
