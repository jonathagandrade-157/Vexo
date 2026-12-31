/**
 * JON-266 F — lista única de pedidos (site, balcão e marketplaces). Funções
 * PURAS: o que cada aba mostra, como as três fontes se juntam por data e como
 * o "Sobrou" vira texto. A leitura do banco fica em `unified-orders.ts`.
 */

export const ORDER_SCOPES = ["todos", "site", "balcao", "marketplaces"] as const;
export type OrderScope = (typeof ORDER_SCOPES)[number];

export const ORDER_SCOPE_LABELS: Record<OrderScope, string> = {
  todos: "Todos",
  site: "Site",
  balcao: "Balcão",
  marketplaces: "Marketplaces",
};

/** Canal de cada linha (o ponto de cor da coluna Canal). */
export type OrderChannelKey = "site" | "balcao" | "mercadolivre" | "shopee" | "tiktokshop";

export const ORDER_CHANNEL_LABELS: Record<OrderChannelKey, string> = {
  site: "Site",
  balcao: "Balcão",
  mercadolivre: "Mercado Livre",
  shopee: "Shopee",
  tiktokshop: "TikTok Shop",
};

/** Classe do ponto de cor de cada canal (só tokens; a cor nunca vai sozinha, o nome do canal está ao lado). */
export const ORDER_CHANNEL_DOT: Record<OrderChannelKey, string> = {
  site: "bg-fg",
  balcao: "bg-fg-muted",
  mercadolivre: "bg-warning",
  shopee: "bg-accent",
  tiktokshop: "bg-neutral",
};

export function isOrderScope(value: string | undefined): value is OrderScope {
  return (ORDER_SCOPES as readonly string[]).includes(value ?? "");
}

/**
 * Qual aba abrir. `canal` explícito vence. Sem `canal`, um link antigo que já
 * traz filtro de pedido do site (status, origem, pagamento, alerta) abre a aba
 * Site, que é onde esses filtros existem; sem nada, a lista é a de todos os canais.
 */
export function resolveOrderScope(canal: string | undefined, hasSiteOnlyFilters: boolean): OrderScope {
  if (isOrderScope(canal)) return canal;
  return hasSiteOnlyFilters ? "site" : "todos";
}

export type OrderStatusTone = "success" | "critical" | "neutral" | "warning" | "brand";

export interface UnifiedOrderRow {
  /** Chave estável (fonte + id). */
  key: string;
  kind: "site" | "balcao" | "canal";
  id: string;
  reference: string;
  channel: OrderChannelKey;
  /** Cliente, ou o que identifica a venda (loja do marketplace, "Consumidor"). */
  customer: string;
  /** Total em reais; `null` = o canal não informou. */
  total: number | null;
  currency: string | null;
  orderedAt: string;
  statusLabel: string;
  statusTone: OrderStatusTone;
  href: string;
  source: { type: "site_order" | "pos_sale" | "channel_order"; id: string };
}

/** Junta as fontes por data (mais recente primeiro) e devolve a página pedida. O desempate é pela chave: a ordem não muda entre cargas. */
export function mergeOrderRows(sources: UnifiedOrderRow[][], page: number, pageSize: number): UnifiedOrderRow[] {
  const all = sources.flat().sort((a, b) => (a.orderedAt === b.orderedAt ? a.key.localeCompare(b.key) : a.orderedAt < b.orderedAt ? 1 : -1));
  const from = (Math.max(1, page) - 1) * pageSize;
  return all.slice(from, from + pageSize);
}

/** Linhas que cada fonte precisa buscar para montar a página `page` da lista misturada. */
export function rowsNeededPerSource(page: number, pageSize: number, maxPage = 25): number {
  return Math.min(Math.max(1, page), maxPage) * pageSize;
}

/** Fontes que cada aba consulta, já cortadas pelo que o usuário pode ver. */
export interface SourceAccess {
  site: boolean;
  balcao: boolean;
  marketplaces: boolean;
}

export function sourcesForScope(scope: OrderScope, access: SourceAccess): SourceAccess {
  return {
    site: access.site && (scope === "todos" || scope === "site"),
    balcao: access.balcao && (scope === "todos" || scope === "balcao"),
    marketplaces: access.marketplaces && (scope === "todos" || scope === "marketplaces"),
  };
}

/** A tela de pedidos abre para quem vê pelo menos uma das fontes. */
export function canOpenOrders(access: SourceAccess): boolean {
  return access.site || access.balcao || access.marketplaces;
}

/** Aba padrão de quem não vê tudo: a primeira que mostra algo. */
export function firstAvailableScope(access: SourceAccess): OrderScope {
  if (Number(access.site) + Number(access.balcao) + Number(access.marketplaces) > 1) return "todos";
  if (access.site) return "site";
  if (access.balcao) return "balcao";
  return "marketplaces";
}

export function visibleScopes(access: SourceAccess): OrderScope[] {
  const list: OrderScope[] = [];
  const count = Number(access.site) + Number(access.balcao) + Number(access.marketplaces);
  if (count > 1) list.push("todos");
  if (access.site) list.push("site");
  if (access.balcao) list.push("balcao");
  if (access.marketplaces) list.push("marketplaces");
  return list;
}

export type ProfitCell =
  | { kind: "value"; cents: number }
  | { kind: "incomplete" }
  | { kind: "pending" }
  | { kind: "error" };

/** Texto da coluna "Sobrou": o número do banco, ou o motivo de não haver número (nunca um zero no lugar). */
export function describeProfit(cell: ProfitCell, format: (cents: number) => string): { text: string; tone: "positive" | "negative" | "muted"; title?: string } {
  switch (cell.kind) {
    case "value":
      return { text: format(cell.cents), tone: cell.cents < 0 ? "negative" : "positive" };
    case "incomplete":
      return { text: "Falta custo", tone: "muted", title: "Há item sem custo cadastrado: o lucro desta venda ainda não fecha." };
    case "pending":
      return { text: "A calcular", tone: "muted", title: "O lucro aparece quando o pagamento é confirmado." };
    case "error":
      return { text: "Indisponível", tone: "muted", title: "Não deu para ler o lucro desta venda agora." };
  }
}
