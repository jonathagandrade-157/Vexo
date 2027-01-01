import "server-only";

/**
 * JON-266 G/K4 — leitura em páginas para o painel de métricas e para a nota de saúde.
 *
 * O PostgREST corta em 1.000 linhas por resposta sem avisar. `fetchAll` pagina até `MAX_ROWS` e, se passar disso, devolve
 * `truncated: true`: quem chama marca o número como "precisa de view (janela)" em vez de somar uma parte e chamar de total.
 * Toda consulta usa o cliente do usuário logado (RLS): nenhuma passa por chave de serviço.
 */

export const PAGE = 1000;
export const MAX_ROWS = 20_000;
/** Quantos `tenant_id` vão num `.in()` (a lista vai na URL da requisição). */
export const IN_CHUNK = 100;

export type PageResult<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

export async function fetchAll<T>(build: (from: number, to: number) => PageResult<T>, label: string): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) {
      console.error(`[master-metrics] ${label}`, { error: error.message });
      throw new Error("Não foi possível carregar as métricas.");
    }
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

export function chunk<T>(items: readonly T[], size: number = IN_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function one<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

/** Vendas que contam como GMV: as mesmas situações do `sales_summary` do painel da loja. */
export const SOLD_STATUSES = ["PAID", "PREPARING", "SHIPPED", "DELIVERED"] as const;
/** Pago e ainda não enviado. */
export const UNSHIPPED_STATUSES = ["PAID", "PREPARING"] as const;
