import type { ReactNode } from "react";

import { Icon } from "@/components/ui/icon";
import { formatInt, formatMoney, formatPercent, formatDays } from "@/components/master/metrics/format";
import { filtersToSearchParams, type MetricsFilters } from "@/features/master/metrics/filters";
import type { ChartKey, ChartTable, ColumnKind } from "@/features/master/metrics/tables";

/**
 * JON-266 G — moldura de cada gráfico: título, fonte ("Como calculamos"), o gráfico, a tabela equivalente e o CSV.
 * Tudo em HTML nativo (`<details>`), então "Ver como tabela" funciona com leitor de tela e sem JavaScript.
 */

function cell(value: string | number | null, kind: ColumnKind): string {
  if (value === null || value === undefined) return "sem dado";
  if (typeof value === "string") return value;
  switch (kind) {
    case "money":
      return formatMoney(value);
    case "percent":
      return formatPercent(value);
    case "days":
      return formatDays(value);
    case "int":
      return formatInt(value);
    default:
      return String(value);
  }
}

export function DataTable({ table, testId }: { table: ChartTable; testId: string }) {
  return (
    <div className="overflow-x-auto" data-testid={testId}>
      <table className="w-full border-collapse text-left">
        <caption className="sr-only">{table.title}</caption>
        <thead>
          <tr>
            {table.columns.map((column) => (
              <th className="border-b border-line px-2 py-2 font-label text-label-sm font-semibold text-on-surface-variant" key={column.label} scope="col">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.length === 0 ? (
            <tr>
              <td className="px-2 py-3 font-body text-body-sm text-on-surface-variant" colSpan={table.columns.length}>
                Nenhum dado neste recorte.
              </td>
            </tr>
          ) : (
            table.rows.map((row, ri) => (
              <tr key={ri}>
                {row.map((value, ci) => (
                  <td className={`border-b border-line/60 px-2 py-2 font-body text-body-sm text-on-surface ${ci > 0 ? "tabular-nums" : ""}`} key={ci}>
                    {cell(value, table.columns[ci]?.kind ?? "text")}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export function exportHref(chart: ChartKey, filters: MetricsFilters): string {
  const params = filtersToSearchParams(filters);
  params.set("grafico", chart);
  return `/master/metricas/exportar?${params.toString()}`;
}

export function ChartCard({
  id,
  title,
  source,
  formula,
  table,
  chartKey,
  filters,
  children,
  wide = false,
  note,
}: {
  id: string;
  title: string;
  /** Tabela e coluna de onde vem o número. */
  source: string;
  formula: string;
  table: ChartTable | null;
  chartKey: ChartKey | null;
  filters: MetricsFilters;
  children: ReactNode;
  wide?: boolean;
  note?: ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-title`} className={`flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-panel p-5 ${wide ? "lg:col-span-12" : "lg:col-span-6"}`} data-testid={`chart-${id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="font-headline text-headline-sm text-on-surface" id={`${id}-title`}>
          {title}
        </h3>
        {chartKey ? (
          <a
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-line px-3 font-label text-label-md text-on-surface hover:bg-surface-container-low focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            data-testid="chart-export"
            download
            href={exportHref(chartKey, filters)}
          >
            <Icon name="download" size={16} />
            Exportar CSV
          </a>
        ) : null}
      </div>
      {children}
      {note ? <p className="font-body text-body-sm text-on-surface-variant">{note}</p> : null}
      <div className="flex flex-col gap-2">
        {table ? (
          <details className="group rounded-lg border border-line/70 px-3 py-2" data-testid="chart-table-toggle">
            <summary className="cursor-pointer font-label text-label-md text-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">Ver como tabela</summary>
            <div className="mt-2">
              <DataTable table={table} testId={`table-${id}`} />
            </div>
          </details>
        ) : null}
        <details className="rounded-lg border border-line/70 px-3 py-2">
          <summary className="cursor-pointer font-label text-label-md text-on-surface-variant focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">Como calculamos</summary>
          <dl className="mt-2 flex flex-col gap-1 font-body text-body-sm text-on-surface-variant">
            <div>
              <dt className="inline font-medium text-on-surface">Fonte: </dt>
              <dd className="inline" data-testid="chart-source">
                {source}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-on-surface">Fórmula: </dt>
              <dd className="inline">{formula}</dd>
            </div>
          </dl>
        </details>
      </div>
    </section>
  );
}
