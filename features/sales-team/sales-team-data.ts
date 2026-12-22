import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Leituras de JON-194 pelo cliente de SESSÃO: RLS e funções security
 * definer decidem permissão e filial. Nunca usa service role.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export interface PdvRegister {
  registerId: string;
  registerName: string;
  branchId: string;
  branchName: string;
  sessionId: string | null;
  openedByName: string | null;
  openedAt: string | null;
  mine: boolean;
}

export async function getMyRegisters(supabase: Supabase, tenantId: string): Promise<PdvRegister[]> {
  const { data, error } = await supabase.rpc("pos_my_registers", { p_tenant_id: tenantId });
  if (error || !Array.isArray(data)) return [];
  return (data as Array<Record<string, unknown>>).map((r) => ({
    registerId: String(r.register_id),
    registerName: String(r.register_name),
    branchId: String(r.branch_id),
    branchName: String(r.branch_name),
    sessionId: (r.session_id as string | null) ?? null,
    openedByName: (r.opened_by_name as string | null) ?? null,
    openedAt: (r.opened_at as string | null) ?? null,
    mine: Boolean(r.mine),
  }));
}

export interface TeamMember {
  userId: string;
  name: string;
  role: string;
  canSell: boolean;
  branchIds: string[];
  commissionBps: number | null;
}

export async function listTeamMembers(supabase: Supabase, tenantId: string): Promise<TeamMember[]> {
  const { data, error } = await supabase.rpc("sales_team_members", { p_tenant_id: tenantId });
  if (error || !Array.isArray(data)) return [];
  return (data as Array<Record<string, unknown>>).map((m) => ({
    userId: String(m.user_id),
    name: String(m.name),
    role: String(m.role),
    canSell: Boolean(m.can_sell),
    branchIds: Array.isArray(m.branch_ids) ? (m.branch_ids as string[]) : [],
    commissionBps: typeof m.commission_bps === "number" ? m.commission_bps : null,
  }));
}

export interface BranchOption {
  id: string;
  name: string;
  isDefault: boolean;
  isActive: boolean;
}

export async function listBranches(supabase: Supabase, tenantId: string): Promise<BranchOption[]> {
  const { data } = await supabase.from("store_branches").select("id, name, is_default, is_active").eq("tenant_id", tenantId).order("is_default", { ascending: false }).order("name");
  return (data ?? []).map((b) => ({ id: b.id as string, name: b.name as string, isDefault: Boolean(b.is_default), isActive: Boolean(b.is_active) }));
}

export interface CustomerRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  document: string | null;
  status: string;
  createdAt: string;
}

export async function listCustomers(supabase: Supabase, tenantId: string, search: string, limit = 50): Promise<CustomerRow[]> {
  let query = supabase.from("customers").select("id, name, email, phone, document, status, created_at").eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(limit);
  const term = search.trim().replace(/[%,()]/g, " ").slice(0, 80);
  if (term) {
    const digits = term.replace(/\D/g, "");
    const filters = [`name.ilike.%${term}%`, `email.ilike.%${term.toLowerCase()}%`];
    if (digits.length >= 4) filters.push(`phone.ilike.%${digits}%`, `document.ilike.%${digits}%`);
    query = query.or(filters.join(","));
  }
  const { data } = await query;
  return (data ?? []).map((c) => ({
    id: c.id as string,
    name: c.name as string,
    email: (c.email as string | null) ?? null,
    phone: (c.phone as string | null) ?? null,
    document: (c.document as string | null) ?? null,
    status: c.status as string,
    createdAt: c.created_at as string,
  }));
}

export interface CustomerHistory {
  customer: CustomerRow & { notes: string | null };
  events: Array<{ kind: string; reference: string; at: string; total: number; status: string; branch: string | null }>;
  totals: { posSales: number; posTotal: number; siteOrders: number; openQuotes: number };
}

export async function getCustomerHistory(supabase: Supabase, tenantId: string, customerId: string): Promise<CustomerHistory | null> {
  const { data, error } = await supabase.rpc("customer_history", { p_tenant_id: tenantId, p_customer_id: customerId });
  if (error || !data) return null;
  const raw = data as { customer: Record<string, unknown>; events: Array<Record<string, unknown>>; totals: Record<string, unknown> };
  return {
    customer: {
      id: String(raw.customer.id),
      name: String(raw.customer.name),
      email: (raw.customer.email as string | null) ?? null,
      phone: (raw.customer.phone as string | null) ?? null,
      document: (raw.customer.document as string | null) ?? null,
      status: String(raw.customer.status),
      createdAt: String(raw.customer.created_at),
      notes: (raw.customer.notes as string | null) ?? null,
    },
    events: raw.events.map((e) => ({
      kind: String(e.kind),
      reference: String(e.reference),
      at: String(e.at),
      total: Number(e.total),
      status: String(e.status),
      branch: (e.branch as string | null) ?? null,
    })),
    totals: {
      posSales: Number(raw.totals.pos_sales ?? 0),
      posTotal: Number(raw.totals.pos_total ?? 0),
      siteOrders: Number(raw.totals.site_orders ?? 0),
      openQuotes: Number(raw.totals.open_quotes ?? 0),
    },
  };
}

export interface QuoteRow {
  id: string;
  code: string;
  status: string;
  total: number;
  customerName: string | null;
  customerId: string | null;
  salespersonName: string | null;
  branchId: string;
  validUntil: string;
  createdAt: string;
  createdByName: string | null;
  note: string | null;
  convertedSaleId: string | null;
}

const QUOTE_COLUMNS = "id, code, status, total, customer_name, customer_id, salesperson_name, branch_id, valid_until, created_at, created_by_name, note, converted_sale_id";

function mapQuote(q: Record<string, unknown>): QuoteRow {
  return {
    id: q.id as string,
    code: q.code as string,
    status: q.status as string,
    total: Number(q.total),
    customerName: (q.customer_name as string | null) ?? null,
    customerId: (q.customer_id as string | null) ?? null,
    salespersonName: (q.salesperson_name as string | null) ?? null,
    branchId: q.branch_id as string,
    validUntil: q.valid_until as string,
    createdAt: q.created_at as string,
    createdByName: (q.created_by_name as string | null) ?? null,
    note: (q.note as string | null) ?? null,
    convertedSaleId: (q.converted_sale_id as string | null) ?? null,
  };
}

export async function listQuotes(supabase: Supabase, tenantId: string, status: string | null, limit = 50): Promise<QuoteRow[]> {
  let query = supabase.from("sales_quotes").select(QUOTE_COLUMNS).eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(limit);
  if (status) query = query.eq("status", status);
  const { data } = await query;
  return (data ?? []).map((q) => mapQuote(q as Record<string, unknown>));
}

export async function getQuote(
  supabase: Supabase,
  tenantId: string,
  quoteId: string,
): Promise<(QuoteRow & { items: Array<{ label: string; quantity: number; unitPrice: number }> }) | null> {
  const { data } = await supabase.from("sales_quotes").select(QUOTE_COLUMNS).eq("tenant_id", tenantId).eq("id", quoteId).maybeSingle();
  if (!data) return null;
  const { data: items } = await supabase.from("sales_quote_items").select("label, quantity, unit_price, position").eq("quote_id", quoteId).order("position");
  return {
    ...mapQuote(data as Record<string, unknown>),
    items: (items ?? []).map((i) => ({ label: i.label as string, quantity: Number(i.quantity), unitPrice: Number(i.unit_price) })),
  };
}

export interface PickupRow {
  id: string;
  code: string;
  status: string;
  saleId: string;
  originBranchId: string;
  pickupBranchId: string;
  customerName: string | null;
  createdAt: string;
  pickedUpAt: string | null;
  pickedUpByName: string | null;
  items: Array<{ label: string; quantity: number }>;
}

export async function listPickups(supabase: Supabase, tenantId: string, onlyOpen: boolean): Promise<PickupRow[]> {
  let query = supabase
    .from("branch_pickups")
    .select("id, code, status, pos_sale_id, origin_branch_id, pickup_branch_id, customer_name, created_at, picked_up_at, picked_up_by_name, branch_pickup_items(label, quantity)")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (onlyOpen) query = query.neq("status", "picked_up");
  const { data } = await query;
  return (data ?? []).map((p) => ({
    id: p.id as string,
    code: p.code as string,
    status: p.status as string,
    saleId: p.pos_sale_id as string,
    originBranchId: p.origin_branch_id as string,
    pickupBranchId: p.pickup_branch_id as string,
    customerName: (p.customer_name as string | null) ?? null,
    createdAt: p.created_at as string,
    pickedUpAt: (p.picked_up_at as string | null) ?? null,
    pickedUpByName: (p.picked_up_by_name as string | null) ?? null,
    items: ((p.branch_pickup_items as Array<{ label: string; quantity: number }> | null) ?? []).map((i) => ({ label: i.label, quantity: Number(i.quantity) })),
  }));
}

export interface CommissionStatement {
  scope: "own" | "all";
  bySalesperson: Array<{ salespersonId: string | null; name: string; sales: number; soldCents: number; adjustmentsCents: number; amountCents: number }>;
  entries: Array<{ id: string; kind: string; salespersonName: string | null; saleNumber: string; protocol: string | null; baseCents: number; rateBps: number; amountCents: number; createdAt: string }>;
}

export async function getCommissionStatement(supabase: Supabase, tenantId: string, from: string, to: string): Promise<CommissionStatement | null> {
  const { data, error } = await supabase.rpc("commission_statement", { p_tenant_id: tenantId, p_from: from, p_to: to, p_user_id: null });
  if (error || !data) return null;
  const raw = data as { scope: "own" | "all"; by_salesperson: Array<Record<string, unknown>>; entries: Array<Record<string, unknown>> };
  return {
    scope: raw.scope,
    bySalesperson: raw.by_salesperson.map((s) => ({
      salespersonId: (s.salesperson_id as string | null) ?? null,
      name: (s.salesperson_name as string | null) ?? "Sem vendedor",
      sales: Number(s.sales ?? 0),
      soldCents: Number(s.sold_cents ?? 0),
      adjustmentsCents: Number(s.adjustments_cents ?? 0),
      amountCents: Number(s.amount_cents ?? 0),
    })),
    entries: raw.entries.map((e) => ({
      id: String(e.id),
      kind: String(e.kind),
      salespersonName: (e.salesperson_name as string | null) ?? null,
      saleNumber: String(e.sale_number),
      protocol: (e.protocol as string | null) ?? null,
      baseCents: Number(e.base_cents),
      rateBps: Number(e.rate_bps),
      amountCents: Number(e.amount_cents),
      createdAt: String(e.created_at),
    })),
  };
}

export async function getDefaultCommissionBps(supabase: Supabase, tenantId: string): Promise<number | null> {
  const { data } = await supabase.from("commission_rules").select("rate_bps").eq("tenant_id", tenantId).is("user_id", null).order("valid_from", { ascending: false }).limit(1).maybeSingle();
  return data ? Number(data.rate_bps) : null;
}

export interface BranchOverview {
  branchId: string;
  name: string;
  isDefault: boolean;
  isActive: boolean;
  sales: number;
  salesTotal: number;
  openRegisters: number;
  registers: Array<{ id: string; name: string; isActive: boolean; openSession: { id: string; openedByName: string | null; openedAt: string } | null }>;
  pickupsToDeliver: number;
  pickupsToSend: number;
}

export async function getBranchOverview(supabase: Supabase, tenantId: string, from: string, to: string): Promise<BranchOverview[] | null> {
  const { data, error } = await supabase.rpc("branch_overview", { p_tenant_id: tenantId, p_from: from, p_to: to });
  if (error || !Array.isArray(data)) return null;
  return (data as Array<Record<string, unknown>>).map((b) => ({
    branchId: String(b.branch_id),
    name: String(b.name),
    isDefault: Boolean(b.is_default),
    isActive: Boolean(b.is_active),
    sales: Number(b.sales ?? 0),
    salesTotal: Number(b.sales_total ?? 0),
    openRegisters: Number(b.open_registers ?? 0),
    registers: ((b.registers as Array<Record<string, unknown>>) ?? []).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      isActive: Boolean(r.is_active),
      openSession: r.open_session
        ? {
            id: String((r.open_session as Record<string, unknown>).id),
            openedByName: ((r.open_session as Record<string, unknown>).opened_by_name as string | null) ?? null,
            openedAt: String((r.open_session as Record<string, unknown>).opened_at),
          }
        : null,
    })),
    pickupsToDeliver: Number(b.pickups_to_deliver ?? 0),
    pickupsToSend: Number(b.pickups_to_send ?? 0),
  }));
}
