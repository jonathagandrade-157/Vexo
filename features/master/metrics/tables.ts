import { HEALTH_BAND_LABELS, HEALTH_BANDS } from "@/features/master/health";
import type { MetricsReport } from "@/features/master/metrics/data";
import { monthLabel, CHANNEL_FILTER_LABELS, type ChannelFilter } from "@/features/master/metrics/filters";
import { buildCsv, type CsvValue } from "@/features/master/metrics/csv";

/**
 * JON-266 G — a tabela por trás de cada gráfico ("Ver como tabela", leitor de tela) e o CSV de cada um.
 *
 * Uma só montagem para as duas saídas, para o CSV nunca divergir do que está na tela. Dinheiro fica em centavos na
 * tabela (a tela formata em R$) e vira reais com duas casas no CSV.
 */

export type ColumnKind = "text" | "int" | "money" | "percent" | "days";

export interface TableColumn {
  label: string;
  kind: ColumnKind;
}

export interface ChartTable {
  title: string;
  columns: TableColumn[];
  rows: Array<Array<string | number | null>>;
}

export const CHART_KEYS = [
  "mrr",
  "receita_plano",
  "faturas",
  "lojas_mes",
  "lojas_segmento",
  "lojas_plano",
  "funil",
  "coorte_trial",
  "gmv_canal",
  "top_lojas",
  "top_segmentos",
  "lojas_vendendo",
  "operacao",
  "saude",
  "saude_risco",
] as const;
export type ChartKey = (typeof CHART_KEYS)[number];

export function isChartKey(value: string | undefined | null): value is ChartKey {
  return (CHART_KEYS as readonly string[]).includes(value ?? "");
}

const text = (label: string): TableColumn => ({ label, kind: "text" });
const int = (label: string): TableColumn => ({ label, kind: "int" });
const money = (label: string): TableColumn => ({ label, kind: "money" });
const percent = (label: string): TableColumn => ({ label, kind: "percent" });

export function chartTable(key: ChartKey, report: MetricsReport): ChartTable {
  const months = report.months;
  switch (key) {
    case "mrr":
      return { title: "MRR por mês", columns: [text("Mês"), money("MRR")], rows: months.map((m, i) => [monthLabel(m), report.revenue.mrrSeries[i] ?? 0]) };
    case "receita_plano": {
      const { byPlan } = report.revenue;
      return {
        title: "Receita por plano",
        columns: [text("Mês"), ...byPlan.plans.map(money), money("Total")],
        rows: months.map((m, i) => [monthLabel(m), ...byPlan.plans.map((p) => byPlan.values[p]?.[i] ?? 0), byPlan.totals[i] ?? 0]),
      };
    }
    case "faturas": {
      const { current, previous } = report.revenue.invoices;
      return {
        title: "Faturas do período",
        columns: [text("Situação"), int("Período atual"), money("Valor atual"), int("Período anterior"), money("Valor anterior")],
        rows: [
          ["Pagas", current.paid.count, current.paid.cents, previous.paid.count, previous.paid.cents],
          ["Falhadas", current.failed.count, current.failed.cents, previous.failed.count, previous.failed.cents],
          ["Em aberto", current.open.count, current.open.cents, previous.open.count, previous.open.cents],
        ],
      };
    }
    case "lojas_mes":
      return {
        title: "Lojas por mês",
        columns: [text("Mês"), int("Ativas no fim do mês"), int("Novas"), int("Canceladas")],
        rows: report.stores.monthly.map((s) => [monthLabel(s.month), s.active, s.created, s.cancelled]),
      };
    case "lojas_segmento":
      return { title: "Lojas por segmento", columns: [text("Segmento"), int("Lojas")], rows: report.stores.bySegment.map((r) => [r.key, r.count]) };
    case "lojas_plano":
      return { title: "Lojas por plano", columns: [text("Plano"), int("Lojas")], rows: report.stores.byPlan.map((r) => [r.key, r.count]) };
    case "funil":
      return {
        title: "Funil de ativação (lojas criadas no período)",
        columns: [text("Etapa"), int("Lojas"), percent("% da etapa anterior"), percent("% das contas criadas")],
        rows: report.activation.funnel.map((s) => [s.label, s.count, s.ofPrevious, s.ofFirst]),
      };
    case "coorte_trial":
      return {
        title: "Conversão do trial por coorte (mês de início)",
        columns: [text("Mês de início"), int("Começaram"), int("Viraram pagantes"), percent("Conversão")],
        rows: report.activation.cohorts.map((c) => [monthLabel(c.month), c.started, c.converted, c.percent]),
      };
    case "gmv_canal": {
      const { byChannel } = report.gmv;
      return {
        title: "GMV das lojas por canal e por mês",
        columns: [text("Mês"), ...byChannel.channels.map((c) => money(CHANNEL_FILTER_LABELS[c as ChannelFilter] ?? c)), money("Total")],
        rows: months.map((m, i) => [monthLabel(m), ...byChannel.channels.map((c) => byChannel.values[c]?.[i] ?? 0), byChannel.totals[i] ?? 0]),
      };
    }
    case "top_lojas":
      return { title: "Top 10 lojas por GMV", columns: [text("Loja"), money("GMV"), int("Pedidos")], rows: report.gmv.top.map((r) => [r.name, r.cents, r.orders]) };
    case "top_segmentos":
      return { title: "Segmentos por GMV", columns: [text("Segmento"), money("GMV"), int("Pedidos")], rows: report.gmv.topSegments.map((r) => [r.key, r.cents, r.orders]) };
    case "lojas_vendendo":
      return { title: "Lojas com pelo menos um pedido no mês", columns: [text("Mês"), int("Lojas")], rows: months.map((m, i) => [monthLabel(m), report.gmv.sellingByMonth[i] ?? 0]) };
    case "operacao":
      return {
        title: "Saúde operacional",
        columns: [text("Indicador"), int("Quantidade"), money("Valor")],
        rows: [
          ["Canais com erro de sincronização", report.operations.channelErrors.connections, null],
          ["Lojas com canal com erro", report.operations.channelErrors.stores, null],
          ["Pagamentos de assinatura falhados no período", report.operations.failedPayments.count, report.operations.failedPayments.cents],
          ["Lojas com canal conectado e sem regra de taxa", report.operations.storesWithoutFeeRule, null],
        ],
      };
    case "saude":
      return {
        title: "Lojas por faixa de saúde",
        columns: [text("Faixa"), int("Lojas")],
        rows: HEALTH_BANDS.map((band) => [HEALTH_BAND_LABELS[band], report.health.distribution[band]]),
      };
    case "saude_risco":
      return {
        title: "Lojas em risco",
        columns: [text("Loja"), int("Nota"), text("Motivo principal")],
        rows: report.health.atRisk.map((r) => [r.name, r.score, r.reason]),
      };
  }
}

/** CSV do gráfico com o recorte atual. Dinheiro em reais (duas casas); percentual e contagem como número. */
export function chartCsv(table: ChartTable): string {
  const rows: CsvValue[][] = table.rows.map((row) =>
    row.map((value, i) => {
      const kind = table.columns[i]?.kind;
      if (typeof value === "number" && kind === "money") return Math.round(value) / 100;
      return value;
    }),
  );
  return buildCsv(
    table.columns.map((c) => (c.kind === "money" ? `${c.label} (R$)` : c.kind === "percent" ? `${c.label} (%)` : c.label)),
    rows,
  );
}
