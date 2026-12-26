/**
 * Contrato do conector de ERP (JON-192). Qualquer ERP real implementa
 * `ErpProvider`; o worker não conhece o fornecedor.
 */

export interface ErpCatalogVariant {
  external_id: string;
  sku?: string | null;
  barcode?: string | null;
  price?: string | null;
  attributes?: Record<string, string>;
}

export interface ErpCatalogItem {
  external_id: string;
  name: string;
  description?: string | null;
  sku?: string | null;
  barcode?: string | null;
  price?: string | null;
  status?: "active" | "inactive";
  /** Versão do item no ERP (carimbo de alteração). Reimportar a mesma versão não gera registro. */
  version?: string;
  variants?: ErpCatalogVariant[];
}

export interface ErpSaleDocument {
  key: string;
  origin: "site" | "pos";
  number: string;
  date: string;
  customer_name: string | null;
  total_cents: number;
  /** Sempre false: o estoque chega ao ERP pelos movimentos (stock_event). */
  moves_stock: false;
  /** Pedido do site (JON-222 Vendas 1): desconto do cupom, frete cobrado e código. Soma dos itens − desconto + frete = total. Ausentes no PDV. */
  discount_cents?: number;
  shipping_cents?: number;
  coupon_code?: string | null;
  items: Array<{ external_id: string | null; sku: string | null; name: string; quantity: number; unit_price_cents: number }>;
}

export interface ErpStockEvent {
  event_id: string;
  external_id: string;
  delta: number;
}

/** Saldo oficial do ERP para um item, com versão crescente e os movimentos da VEXO já incluídos. */
export interface ErpBalance {
  external_id: string;
  balance: number;
  version: number;
  absorbed: string[];
}

export interface ErpProvider {
  listCatalog(): Promise<ErpCatalogItem[]>;
  /** O ERP deduplica pela `key`: reenviar devolve o mesmo id externo. */
  postSale(document: ErpSaleDocument): Promise<{ externalId: string; duplicate: boolean }>;
  /** O ERP deduplica pelo `event_id`. */
  pushStockEvent(event: ErpStockEvent): Promise<ErpBalance>;
  getBalances(externalIds: string[]): Promise<ErpBalance[]>;
}

/** Falha de transporte (indisponível, tempo esgotado, resposta perdida): tentar de novo. */
export class ErpTransportError extends Error {
  constructor(readonly code: string) {
    super(`erp transport: ${code}`);
    this.name = "ErpTransportError";
  }
}

/** O ERP recusou o conteúdo: precisa de revisão humana, repetir não resolve. */
export class ErpRejectedError extends Error {
  constructor(
    readonly code: string,
    readonly detail: string,
  ) {
    super(`erp rejected: ${code}`);
    this.name = "ErpRejectedError";
  }
}

export interface ClaimedRecord {
  id: string;
  kind: "catalog_item" | "sale" | "stock_event";
  key: string;
  attempt: number;
  document: unknown;
}

export type FinishOutcome = "succeeded" | "retry" | "review" | "release";

/** Acesso ao banco usado pelo worker (service_role). */
export interface ErpStore {
  claim(connectionId: string, limit: number): Promise<ClaimedRecord[]>;
  finish(recordId: string, attempt: number, outcome: FinishOutcome, externalId: string | null, errorCode: string | null, errorMessage: string | null, result: unknown): Promise<string>;
  applyCatalogItem(recordId: string, attempt: number): Promise<{ status: string }>;
  enqueueCatalog(connectionId: string, items: ErpCatalogItem[]): Promise<{ queued: number; unchanged: number }>;
  confirmBalance(connectionId: string, balance: ErpBalance): Promise<{ status: string }>;
  linkedStockUnits(connectionId: string): Promise<string[]>;
  markSynced(connectionId: string): Promise<void>;
}
