import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";

export interface FinanceTitleRow {
  id: string;
  code: string;
  direction: "payable" | "receivable";
  sourceType: string;
  sourceRef: string | null;
  counterparty: string | null;
  description: string;
  installment: number;
  installments: number;
  dueDate: string;
  amountCents: number;
  paidCents: number;
  adjustedCents: number;
  status: string;
}

export interface FinanceTitleDetail extends FinanceTitleRow {
  settlements: Array<{ id: string; amountCents: number; settledOn: string; method: string; reversalOf: string | null; reversed: boolean; note: string | null }>;
  adjustments: Array<{ kind: string; amountCents: number; note: string | null; createdAt: string }>;
}

export interface CashFlowDay {
  day: string;
  forecastIn: number;
  forecastOut: number;
  realizedIn: number;
  realizedOut: number;
}

export interface StatementImport {
  id: string;
  kind: "bank" | "payout";
  fileName: string;
  importedAt: string;
  lines: Array<{
    id: string;
    lineNo: number;
    occurredOn: string;
    reference: string | null;
    batch: string | null;
    amountCents: number;
    feeCents: number | null;
    shippingCents: number | null;
    adjustmentCents: number | null;
    status: string;
    expectedCents: number | null;
    differenceCents: number | null;
    resolution: string | null;
    titleId: string | null;
    titleCode: string | null;
  }>;
}

type RawTitle = {
  id: string;
  code: string;
  direction: "payable" | "receivable";
  source_type: string;
  source_ref: string | null;
  counterparty: string | null;
  description: string;
  installment: number;
  installments: number;
  due_date: string;
  amount_cents: number | string;
  paid_cents: number | string;
  adjusted_cents: number | string;
  status: string;
};

const TITLE_COLUMNS = "id, code, direction, source_type, source_ref, counterparty, description, installment, installments, due_date, amount_cents, paid_cents, adjusted_cents, status";

function mapTitle(t: RawTitle): FinanceTitleRow {
  return {
    id: t.id,
    code: t.code,
    direction: t.direction,
    sourceType: t.source_type,
    sourceRef: t.source_ref,
    counterparty: t.counterparty,
    description: t.description,
    installment: t.installment,
    installments: t.installments,
    dueDate: t.due_date,
    amountCents: Number(t.amount_cents),
    paidCents: Number(t.paid_cents),
    adjustedCents: Number(t.adjusted_cents),
    status: t.status,
  };
}

export async function listFinanceTitles(tenantId: string, filter: { direction?: "payable" | "receivable"; open?: boolean; query?: string }): Promise<FinanceTitleRow[]> {
  const supabase = await createSupabaseServerClient();
  let q = supabase.from("finance_titles").select(TITLE_COLUMNS).eq("tenant_id", tenantId).order("due_date").order("code").limit(200);
  if (filter.direction) q = q.eq("direction", filter.direction);
  if (filter.open) q = q.in("status", ["open", "partial"]);
  const text = filter.query?.trim().replace(/[%,()]/g, "");
  if (text) q = q.or(`code.ilike.%${text}%,source_ref.ilike.%${text}%,counterparty.ilike.%${text}%,description.ilike.%${text}%`);
  const { data } = await q;
  return ((data ?? []) as RawTitle[]).map(mapTitle);
}

export async function getFinanceTitle(tenantId: string, id: string): Promise<FinanceTitleDetail | null> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("finance_titles")
    .select(`${TITLE_COLUMNS}, finance_settlements(id, amount_cents, settled_on, method, reversal_of, note, created_at), finance_adjustments(kind, amount_cents, note, created_at)`)
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .maybeSingle();
  if (!data) return null;
  const raw = data as unknown as RawTitle & {
    finance_settlements: Array<{ id: string; amount_cents: number | string; settled_on: string; method: string; reversal_of: string | null; note: string | null; created_at: string }>;
    finance_adjustments: Array<{ kind: string; amount_cents: number | string; note: string | null; created_at: string }>;
  };
  const reversed = new Set(raw.finance_settlements.map((s) => s.reversal_of).filter(Boolean));
  return {
    ...mapTitle(raw),
    settlements: [...raw.finance_settlements]
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((s) => ({ id: s.id, amountCents: Number(s.amount_cents), settledOn: s.settled_on, method: s.method, reversalOf: s.reversal_of, reversed: reversed.has(s.id), note: s.note })),
    adjustments: raw.finance_adjustments.map((a) => ({ kind: a.kind, amountCents: Number(a.amount_cents), note: a.note, createdAt: a.created_at })),
  };
}

export async function getCashFlow(tenantId: string, from: string, to: string): Promise<CashFlowDay[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.rpc("finance_cash_flow", { p_tenant_id: tenantId, p_from: from, p_to: to });
  type Row = { day: string; forecast_in: number | string; forecast_out: number | string; realized_in: number | string; realized_out: number | string };
  return ((data ?? []) as Row[]).map((r) => ({
    day: r.day,
    forecastIn: Number(r.forecast_in),
    forecastOut: Number(r.forecast_out),
    realizedIn: Number(r.realized_in),
    realizedOut: Number(r.realized_out),
  }));
}

export async function listStatementImports(tenantId: string): Promise<StatementImport[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("finance_statement_imports")
    .select(
      "id, kind, file_name, imported_at, finance_statement_lines(id, line_no, occurred_on, reference, batch, amount_cents, fee_cents, shipping_cents, adjustment_cents, status, expected_cents, difference_cents, resolution, title_id, finance_titles(code))",
    )
    .eq("tenant_id", tenantId)
    .order("imported_at", { ascending: false })
    .limit(10);
  type Raw = {
    id: string;
    kind: "bank" | "payout";
    file_name: string;
    imported_at: string;
    finance_statement_lines: Array<{
      id: string;
      line_no: number;
      occurred_on: string;
      reference: string | null;
      batch: string | null;
      amount_cents: number | string;
      fee_cents: number | string | null;
      shipping_cents: number | string | null;
      adjustment_cents: number | string | null;
      status: string;
      expected_cents: number | string | null;
      difference_cents: number | string | null;
      resolution: string | null;
      title_id: string | null;
      finance_titles: { code: string } | null;
    }>;
  };
  const num = (v: number | string | null) => (v === null ? null : Number(v));
  return ((data ?? []) as unknown as Raw[]).map((i) => ({
    id: i.id,
    kind: i.kind,
    fileName: i.file_name,
    importedAt: i.imported_at,
    lines: [...i.finance_statement_lines]
      .sort((a, b) => a.line_no - b.line_no)
      .map((l) => ({
        id: l.id,
        lineNo: l.line_no,
        occurredOn: l.occurred_on,
        reference: l.reference,
        batch: l.batch,
        amountCents: Number(l.amount_cents),
        feeCents: num(l.fee_cents),
        shippingCents: num(l.shipping_cents),
        adjustmentCents: num(l.adjustment_cents),
        status: l.status,
        expectedCents: num(l.expected_cents),
        differenceCents: num(l.difference_cents),
        resolution: l.resolution,
        titleId: l.title_id,
        titleCode: l.finance_titles?.code ?? null,
      })),
  }));
}
