/**
 * Financeiro (JON-189): rótulos, valores em centavos e leitura de extratos.
 * O banco recalcula saldos e é a autoridade; aqui só se lê o arquivo e se
 * formata para a tela.
 */

export type FinanceResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

export const DIRECTION_LABELS = { payable: "A pagar", receivable: "A receber" } as const;
export const TITLE_STATUS_LABELS: Record<string, string> = { open: "Em aberto", partial: "Parcial", paid: "Quitado", cancelled: "Cancelado" };
export const SOURCE_LABELS: Record<string, string> = {
  purchase_payable: "Compra",
  purchase_credit: "Crédito de fornecedor",
  pos_sale: "Venda no balcão",
  after_sales: "Troca/devolução",
  site_order: "Pedido do site",
  channel_order: "Marketplace",
  manual: "Lançamento manual",
};
export const METHOD_LABELS: Record<string, string> = {
  cash: "Dinheiro",
  pix: "Pix",
  card: "Cartão",
  bank_transfer: "Transferência",
  boleto: "Boleto",
  marketplace_payout: "Repasse do marketplace",
  other: "Outro",
};
export const LINE_STATUS_LABELS: Record<string, string> = {
  unmatched: "Sem par",
  matched: "Conciliada",
  difference: "Diferença a revisar",
  resolved: "Revisada",
  ignored: "Ignorada",
};
export const RESOLUTION_LABELS: Record<string, string> = { fee: "Taxa", shipping: "Frete", adjustment: "Ajuste", reopened: "Reaberto para cobrança", ignored: "Ignorada" };

export function formatCents(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** "1.234,56", "1234.56", "-77,00", "R$ 80" → centavos (com sinal). null se inválido. */
export function parseAmountToCents(raw: string): number | null {
  let text = raw.trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  if (!text) return null;
  let negative = false;
  if (text.startsWith("-")) {
    negative = true;
    text = text.slice(1);
  } else if (text.startsWith("(") && text.endsWith(")")) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (/,\d{1,2}$/.test(text)) text = text.replace(/\./g, "").replace(",", ".");
  else if (/\.\d{1,2}$/.test(text)) text = text.replace(/,/g, "");
  else text = text.replace(/[.,]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  if (!Number.isSafeInteger(cents) || cents > 100_000_000_000) return null;
  return negative ? -cents : cents;
}

/** "2026-12-20" ou "20/12/2026" → "2026-12-20". */
export function parseDate(raw: string): string | null {
  const t = raw.trim();
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (br) [d, m, y] = [Number(br[1]), Number(br[2]), Number(br[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export interface BankLine {
  line_no: number;
  date: string;
  description: string;
  reference: string;
  amount_cents: number;
}
export interface PayoutLine {
  line_no: number;
  date: string;
  reference: string;
  batch: string;
  gross_cents: number;
  fee_cents: number;
  shipping_cents: number;
  adjustment_cents: number;
  net_cents: number;
}

const MAX_LINES = 5000;

function splitRows(text: string): string[][] {
  const rows = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  const sep = (rows[0] ?? "").includes(";") ? ";" : ",";
  return rows.map((r) => r.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, "$1")));
}

function hasHeader(row: string[]) {
  return row.some((c) => /^(data|date|pedido|referencia|referência|valor|descricao|descrição)$/i.test(c));
}

/**
 * Extrato identificado do banco: data;descrição;referência;valor (com
 * sinal). A referência é o código do título (FIN-000123) ou o número da
 * venda/pedido. Cabeçalho opcional.
 */
export function parseBankStatement(text: string): { ok: true; lines: BankLine[] } | { ok: false; error: string } {
  const rows = splitRows(text);
  const body = rows.length > 0 && hasHeader(rows[0]!) ? rows.slice(1) : rows;
  if (body.length === 0) return { ok: false, error: "O arquivo não tem linhas." };
  if (body.length > MAX_LINES) return { ok: false, error: `Envie até ${MAX_LINES} linhas por arquivo.` };
  const lines: BankLine[] = [];
  for (const [i, cols] of body.entries()) {
    if (cols.length < 4) return { ok: false, error: `Linha ${i + 1}: esperado data;descrição;referência;valor.` };
    const date = parseDate(cols[0]!);
    const amount = parseAmountToCents(cols[3]!);
    if (!date) return { ok: false, error: `Linha ${i + 1}: data inválida.` };
    if (amount === null || amount === 0) return { ok: false, error: `Linha ${i + 1}: valor inválido.` };
    lines.push({ line_no: i + 1, date, description: cols[1]!.slice(0, 300), reference: cols[2]!.slice(0, 120), amount_cents: amount });
  }
  return { ok: true, lines };
}

/**
 * Relatório de repasse do marketplace:
 * data;pedido;lote;bruto;taxa;frete;ajuste;líquido. O líquido é o que caiu
 * na conta; taxa, frete e ajuste discriminam a diferença para o bruto.
 */
export function parsePayoutReport(text: string): { ok: true; lines: PayoutLine[] } | { ok: false; error: string } {
  const rows = splitRows(text);
  const body = rows.length > 0 && hasHeader(rows[0]!) ? rows.slice(1) : rows;
  if (body.length === 0) return { ok: false, error: "O arquivo não tem linhas." };
  if (body.length > MAX_LINES) return { ok: false, error: `Envie até ${MAX_LINES} linhas por arquivo.` };
  const lines: PayoutLine[] = [];
  for (const [i, cols] of body.entries()) {
    if (cols.length < 8) return { ok: false, error: `Linha ${i + 1}: esperado data;pedido;lote;bruto;taxa;frete;ajuste;líquido.` };
    const date = parseDate(cols[0]!);
    if (!date) return { ok: false, error: `Linha ${i + 1}: data inválida.` };
    if (!cols[1]) return { ok: false, error: `Linha ${i + 1}: informe o pedido.` };
    const values = cols.slice(3, 8).map(parseAmountToCents);
    if (values.some((v) => v === null)) return { ok: false, error: `Linha ${i + 1}: valor inválido.` };
    const [gross, fee, shipping, adjustment, net] = values as number[];
    if (net! <= 0) return { ok: false, error: `Linha ${i + 1}: líquido precisa ser positivo.` };
    lines.push({
      line_no: i + 1,
      date,
      reference: cols[1]!.slice(0, 120),
      batch: cols[2]!.slice(0, 120),
      gross_cents: gross!,
      fee_cents: Math.abs(fee!),
      shipping_cents: Math.abs(shipping!),
      adjustment_cents: adjustment!,
      net_cents: net!,
    });
  }
  return { ok: true, lines };
}

export function describeFinanceError(message: string | undefined): string {
  const m = message ?? "";
  if (m.includes("amount above the open balance")) return "Valor acima do saldo em aberto.";
  if (m.includes("title is cancelled")) return "Este título está cancelado.";
  if (m.includes("a reversal cannot be reversed")) return "Um estorno não pode ser estornado.";
  if (m.includes("describe the reversal")) return "Informe o motivo do estorno.";
  if (m.includes("line has no difference")) return "Esta linha não tem diferença a revisar.";
  if (m.includes("insufficient permission")) return "Você não tem permissão para esta ação.";
  if (m.includes("invalid period")) return "Período inválido (até 400 dias).";
  if (m.includes("invalid")) return "Dados inválidos. Revise e tente de novo.";
  return "Não foi possível concluir. Tente de novo.";
}
