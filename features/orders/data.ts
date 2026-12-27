import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  ORDER_STATUSES,
  type OrderSource,
  type OrderStatus,
  type PaymentChannel,
  type RequestedPaymentMethod,
} from "./schema";
import { AWAITING_STORE_PAYMENT_ALERT, READY_TO_PREPARE_ALERT } from "./order-alerts";
import { PAID_AFTER_CANCEL_ALERT, PAID_AFTER_CANCEL_ORDER_STATUS, PAID_AFTER_CANCEL_PAYMENT_STATUS } from "./paid-after-cancel";
import { brasiliaPeriodStartISO } from "@/lib/date/brasilia";
import type { SiteOrderFinanceState } from "@/features/orders/paid-after-cancel";

const PAGE_SIZE = 20;

export interface OrderListRow {
  id: string;
  order_number: string;
  customer_name: string;
  customer_email: string;
  created_at: string;
  total: number;
  status: OrderStatus;
  payment_status: string;
  shipping_method: string | null;
  order_source: OrderSource;
  payment_channel: PaymentChannel;
  requested_payment_method: RequestedPaymentMethod | null;
  cash_change_for: number | null;
}

export interface OrderListResult {
  orders: OrderListRow[];
  total: number;
  page: number;
  pageCount: number;
  /** A leitura falhou: a tela diz que não carregou (nunca "nenhum pedido"). */
  failed: boolean;
}

/**
 * Sanitiza o termo de busca antes de interpolar em `.or()` (PostgREST):
 * `,` e `(`/`)` têm significado de sintaxe de filtro ali (poderiam
 * confundir a query com condições extras) e `%`/`_` são curingas do
 * `LIKE` — todos tratados como texto literal, nunca sintaxe. Isto não é
 * uma questão de isolamento de tenant (o `.eq("tenant_id", ...)` abaixo
 * é um parâmetro top-level, sempre combinado com AND pelo PostgREST,
 * portanto nunca afetado pelo conteúdo de `.or()`) — é só para a busca
 * se comportar como o lojista espera.
 */
function sanitizeSearchTerm(raw: string): string {
  return raw
    .replace(/[,()]/g, " ")
    .replace(/[%_\\]/g, (c) => `\\${c}`)
    .trim()
    .slice(0, 100);
}

/** Fase D2-B.3 — mesmo raciocínio: número/nome/e-mail já buscavam; telefone (auditoria §10: "Busca: ... Telefone") passa a entrar no mesmo `.or()`, mesma sanitização. */
export interface ListOrdersOptions {
  search?: string;
  status?: string;
  origin?: string;
  payment?: string;
  period?: string;
  /**
   * `cancelado-com-pagamento`: só pedidos cancelados com pagamento aprovado (JON-222 rev4/4b).
   * `confirmar-pagamento`: pagamento combinado com a loja ainda não confirmado (pedido não cancelado).
   */
  alert?: string;
  page?: number;
}

/**
 * JON-222 rev4 — a mesma condição para o filtro da lista e para o card do
 * painel: pedido cancelado com pagamento aprovado. Genérico para servir
 * às duas consultas (lista com `range` e contagem com `head`).
 */
export interface EqFilterable {
  eq(column: string, value: string): EqFilterable;
  neq(column: string, value: string): EqFilterable;
}

export function withPaidAfterCancel<Q>(query: Q): Q {
  // Tipo mínimo: os tipos do PostgREST estouram a inferência (TS2589) num helper genérico.
  const filtered = (query as unknown as EqFilterable)
    .eq("status", PAID_AFTER_CANCEL_ORDER_STATUS)
    .eq("payment_status", PAID_AFTER_CANCEL_PAYMENT_STATUS);
  return filtered as unknown as Q;
}

/** Pagamento combinado com a loja (WhatsApp) que ela ainda não confirmou; pedido cancelado não entra. */
export function withAwaitingStorePayment<Q>(query: Q): Q {
  const filtered = (query as unknown as EqFilterable).eq("payment_status", "EXTERNAL").neq("status", "CANCELLED");
  return filtered as unknown as Q;
}

/** Pago a preparar: PAID com pagamento APPROVED (o reembolsado segue PAID e fica de fora). */
export function withReadyToPrepare<Q>(query: Q): Q {
  const filtered = (query as unknown as EqFilterable).eq("status", "PAID").eq("payment_status", "APPROVED");
  return filtered as unknown as Q;
}

/**
 * Total de pedidos com os mesmos filtros da lista (`listOrders`): o número
 * do painel é sempre o total da lista que o link abre. `null` = a leitura
 * falhou (a tela diz "não deu para carregar", nunca zero).
 */
export async function countOrders(tenantId: string, opts: Omit<ListOrdersOptions, "page">): Promise<number | null> {
  const supabase = await createSupabaseServerClient();
  const { count, error } = await applyOrderFilters(buildBaseOrdersQuery(supabase, tenantId, true), opts);
  if (error) {
    console.error("[countOrders] failed", { tenantId, error: error.message });
    return null;
  }
  return count ?? 0;
}

/**
 * Título a receber do pedido do site no financeiro (parcela 1, criado no
 * commit da transação que criou o pedido, com o total final). Pedido pago
 * antes da correção de 26/12 pode não ter título: o aviso não fala do
 * financeiro. Lido com a sessão do lojista: sem `finance.view` a
 * RLS não devolve a linha e o resultado é `null` (o aviso não fala do
 * financeiro).
 */
export async function getSiteOrderFinanceState(tenantId: string, orderId: string): Promise<SiteOrderFinanceState> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("finance_titles")
    .select("paid_cents")
    .eq("tenant_id", tenantId)
    .eq("source_type", "site_order")
    .eq("source_id", orderId)
    .eq("installment", 1)
    .maybeSingle();
  if (error) {
    console.error("[getSiteOrderFinanceState] failed", { tenantId, orderId, error: error.message });
    return null;
  }
  if (!data) return null;
  return Number(data.paid_cents) > 0 ? "received" : "not_received";
}

const PERIOD_TO_DAYS: Record<string, number> = { today: 1, "7d": 7, "30d": 30 };

/**
 * Traduz o filtro de "Pagamento" (um único menu, do jeito que o lojista
 * pensa) para os dois eixos reais já existentes no banco — nunca um
 * valor novo é gravado, isto só molda a query de leitura.
 */
function applyPaymentFilter(query: OrdersQuery, payment: string | undefined): OrdersQuery {
  if (payment === "mercadopago") return query.eq("payment_channel", "gateway");
  if (payment === "pix" || payment === "cash" || payment === "card") {
    return query.eq("payment_channel", "external").eq("requested_payment_method", payment);
  }
  return query;
}

const ORDER_LIST_COLUMNS =
  "id, order_number, customer_name, customer_email, customer_phone, created_at, total, status, payment_status, shipping_method, order_source, payment_channel, requested_payment_method, cash_change_for";

/** `head`: só o total (contagem do painel), com as mesmas colunas e filtros da lista. */
function buildBaseOrdersQuery(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, tenantId: string, head = false) {
  return supabase.from("orders").select(ORDER_LIST_COLUMNS, { count: "exact", head }).eq("tenant_id", tenantId);
}

type OrdersQuery = ReturnType<typeof buildBaseOrdersQuery>;

/** Os filtros da lista, num lugar só: a contagem do painel (`countOrders`) passa pelos mesmos. */
function applyOrderFilters(base: OrdersQuery, opts: Omit<ListOrdersOptions, "page">): OrdersQuery {
  let query = base;
  // Aceita uma lista separada por vírgula (ex.: "PENDING,PAID") além de um
  // único valor — usado pelas abas da lista (Fase D2-B.3 §11: "Novos"
  // agrupa PENDING+PAID sem criar um status novo no banco). Continua
  // 100% compatível com o filtro de status anterior (um único valor é só
  // uma lista de tamanho 1).
  if (opts.status) {
    const statuses = opts.status.split(",").filter((s) => (ORDER_STATUSES as readonly string[]).includes(s));
    if (statuses.length === 1) query = query.eq("status", statuses[0]);
    else if (statuses.length > 1) query = query.in("status", statuses);
  }

  if (opts.origin === "vexo_checkout" || opts.origin === "whatsapp") {
    query = query.eq("order_source", opts.origin);
  }

  query = applyPaymentFilter(query, opts.payment);

  if (opts.alert === PAID_AFTER_CANCEL_ALERT) query = withPaidAfterCancel(query);
  if (opts.alert === AWAITING_STORE_PAYMENT_ALERT) query = withAwaitingStorePayment(query);
  if (opts.alert === READY_TO_PREPARE_ALERT) query = withReadyToPrepare(query);

  const periodDays = opts.period ? PERIOD_TO_DAYS[opts.period] : undefined;
  if (periodDays !== undefined) {
    // Início em 00:00 de Brasília (o servidor roda em UTC); mesma janela do sales_summary.
    query = query.gte("created_at", brasiliaPeriodStartISO(periodDays));
  }

  const search = opts.search?.trim();
  if (search) {
    const term = sanitizeSearchTerm(search);
    if (term.length > 0) {
      query = query.or(
        `order_number.ilike.%${term}%,customer_name.ilike.%${term}%,customer_email.ilike.%${term}%,customer_phone.ilike.%${term}%`,
      );
    }
  }

  return query;
}

/** Sempre escopada ao tenant do chamador (defesa em profundidade — RLS de `orders.view`, Etapa 10, já escopa por si só). */
export async function listOrders(tenantId: string, opts: ListOrdersOptions): Promise<OrderListResult> {
  const supabase = await createSupabaseServerClient();
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const query = applyOrderFilters(buildBaseOrdersQuery(supabase, tenantId), opts).order("created_at", { ascending: false }).range(from, to);

  const { data, count, error } = await query;
  if (error) {
    console.error("[listOrders] failed", { tenantId, error: error.message });
    return { orders: [], total: 0, page, pageCount: 1, failed: true };
  }

  return {
    orders: (data ?? []) as OrderListRow[],
    total: count ?? 0,
    page,
    pageCount: Math.max(1, Math.ceil((count ?? 0) / PAGE_SIZE)),
    failed: false,
  };
}

/** D20.5 — snapshot de um par opção/valor da variante comprada, na ordem de exibição (product_options.position) no momento da compra. */
export interface OrderItemVariantOption {
  option: string;
  value: string;
}

export interface OrderDetailItem {
  id: string;
  product_name: string;
  product_slug: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
  /**
   * D20.5 — NULL para produto simples. Quando o item era de variante mas
   * ela foi excluída depois da compra, variant_id volta a ser NULL
   * (ON DELETE SET NULL) mesmo com variant_sku/variant_label/
   * variant_options preenchidos — o snapshot nunca desaparece.
   */
  variant_id: string | null;
  variant_sku: string | null;
  variant_label: string | null;
  variant_options: OrderItemVariantOption[] | null;
}

export interface OrderStatusHistoryEntry {
  id: string;
  action: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  actor_type: string;
  reason: string | null;
  created_at: string;
}

export interface OrderDetail {
  id: string;
  order_number: string;
  status: OrderStatus;
  payment_status: string;
  order_source: OrderSource;
  payment_channel: PaymentChannel;
  requested_payment_method: RequestedPaymentMethod | null;
  cash_change_for: number | null;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  /** D3.1: nulo quando a modalidade é retirada na loja (shipping_provider = 'pickup') — nunca o endereço da loja usado como se fosse do cliente. */
  shipping_address: {
    zip: string;
    street: string;
    number: string;
    complement?: string;
    neighborhood: string;
    city: string;
    state: string;
  } | null;
  subtotal: number;
  discount_total: number;
  shipping_total: number;
  total: number;
  shipping_method: string | null;
  shipping_provider: "flat_rate" | "own_delivery" | "pickup" | null;
  shipping_estimated_days: number | null;
  internal_note: string | null;
  created_at: string;
  updated_at: string;
  items: OrderDetailItem[];
  history: OrderStatusHistoryEntry[];
}

/** `id` é escopado por (tenant_id, id) desde a busca inicial — nunca lido por id sozinho antes de confirmar o tenant (mesmo princípio de get_order_confirmation, Etapa 10). */
export async function getOrderDetail(tenantId: string, orderId: string): Promise<OrderDetail | null> {
  const supabase = await createSupabaseServerClient();

  const { data: order } = await supabase
    .from("orders")
    .select(
      "id, order_number, status, payment_status, order_source, payment_channel, requested_payment_method, cash_change_for, customer_name, customer_email, customer_phone, shipping_address, subtotal, discount_total, shipping_total, total, shipping_method, shipping_provider, shipping_estimated_days, internal_note, created_at, updated_at",
    )
    .eq("id", orderId)
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (!order) return null;

  const [{ data: items }, { data: history }] = await Promise.all([
    supabase
      .from("order_items")
      .select("id, product_name, product_slug, quantity, unit_price, subtotal, variant_id, variant_sku, variant_label, variant_options")
      .eq("order_id", orderId)
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: true }),
    supabase
      .from("audit_logs")
      .select("id, action, before, after, actor_type, reason, created_at")
      .eq("tenant_id", tenantId)
      .eq("resource_type", "order")
      .eq("resource_id", orderId)
      .in("action", [
        "ORDER_CREATED",
        "ORDER_STATUS_CHANGED",
        "ORDER_PAYMENT_CONFIRMED",
        "FULFILLMENT_OPENED",
        "FULFILLMENT_PACKED",
        "FULFILLMENT_SHIPPED",
        "FULFILLMENT_READY_FOR_PICKUP",
        "FULFILLMENT_PICKED_UP",
        "FULFILLMENT_DELIVERED",
      ])
      .order("created_at", { ascending: true }),
  ]);

  return {
    ...(order as unknown as Omit<OrderDetail, "items" | "history">),
    items: (items ?? []) as OrderDetailItem[],
    history: (history ?? []) as OrderStatusHistoryEntry[],
  };
}
