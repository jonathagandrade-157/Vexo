import Link from "next/link";

import "./metrics-charts.css";

/**
 * JON-266 G — gráficos em SVG e HTML próprios (zero biblioteca nova: o peso da rota é só este código).
 *
 * Server Components, sem estado. Cada gráfico:
 *  - cabe em 560 px no mínimo e rola na horizontal abaixo disso (região focável, com nome);
 *  - usa a paleta `--chart-N` (matiz + claridade, 3:1 contra o fundo) e, nas linhas, marcadores diferentes por série;
 *  - tem nome acessível com o resumo e uma tabela equivalente ao lado (`ChartCard` → "Ver como tabela");
 *  - nos que filtram (plano, canal, segmento), cada barra/fatia é um link que liga o filtro cruzado pela URL.
 */

export const SERIES_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)"] as const;
export const colorOf = (index: number) => SERIES_COLORS[index % SERIES_COLORS.length]!;

const W = 720;
const H = 280;
const M = { top: 14, right: 30, bottom: 34, left: 70 };
const PLOT_W = W - M.left - M.right;
const PLOT_H = H - M.top - M.bottom;

/** Teto "redondo" do eixo: 1, 2, 2,5, 5 ou 10 vezes uma potência de 10. */
export function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const n = value / power;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return step * power;
}

export interface ChartSeries {
  key: string;
  name: string;
  values: number[];
  /** Link do filtro cruzado desta série (barra empilhada/agrupada); sem `href`, não é clicável. */
  href?: string;
  /** `true` quando este filtro já está ligado (destaca e o link desliga). */
  active?: boolean;
}

function Axis({ max, format, ticks = 4 }: { max: number; format: (n: number) => string; ticks?: number }) {
  return (
    <g aria-hidden="true">
      {Array.from({ length: ticks + 1 }, (_, i) => {
        const value = (max / ticks) * i;
        const y = M.top + PLOT_H - (PLOT_H * i) / ticks;
        return (
          <g key={i}>
            <line stroke="rgb(var(--color-line))" strokeWidth={1} x1={M.left} x2={W - M.right} y1={y} y2={y} />
            <text fill="rgb(var(--color-fg-muted))" fontSize={12} textAnchor="end" x={M.left - 8} y={y + 4}>
              {format(value)}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function XLabels({ labels, step }: { labels: string[]; step: (i: number) => number }) {
  const every = labels.length > 12 ? 2 : 1;
  return (
    <g aria-hidden="true">
      {labels.map((label, i) =>
        i % every === 0 ? (
          <text key={label} fill="rgb(var(--color-fg-muted))" fontSize={12} textAnchor="middle" x={step(i)} y={H - 10}>
            {label}
          </text>
        ) : null,
      )}
    </g>
  );
}

function Marker({ shape, x, y, color, children }: { shape: number; x: number; y: number; color: string; children?: React.ReactNode }) {
  const s = 4.5;
  switch (shape % 3) {
    case 0:
      return (
        <circle cx={x} cy={y} fill={color} r={s}>
          {children}
        </circle>
      );
    case 1:
      return (
        <rect fill={color} height={s * 2} width={s * 2} x={x - s} y={y - s}>
          {children}
        </rect>
      );
    default:
      return (
        <polygon fill={color} points={`${x},${y - s - 1} ${x + s + 1},${y} ${x},${y + s + 1} ${x - s - 1},${y}`}>
          {children}
        </polygon>
      );
  }
}

export function Scroller({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div aria-label={label} className="flex flex-row-reverse overflow-x-auto rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus" role="region" tabIndex={0}>
      {/* row-reverse: no celular a rolagem começa pela ponta direita, onde está o mês mais recente. */}
      <div className="min-w-[560px] flex-1 shrink-0">{children}</div>
    </div>
  );
}

export function Legend({ items }: { items: Array<{ key: string; name: string }> }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1" data-testid="chart-legend">
      {items.map((item, i) => (
        <li className="flex items-center gap-1.5 font-label text-label-sm text-on-surface-variant" key={item.key}>
          <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: colorOf(i) }} />
          {item.name}
        </li>
      ))}
    </ul>
  );
}

export function LineChart({ labels, series, format, ariaLabel }: { labels: string[]; series: ChartSeries[]; format: (n: number) => string; ariaLabel: string }) {
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const x = (i: number) => M.left + (labels.length <= 1 ? PLOT_W / 2 : (PLOT_W * i) / (labels.length - 1));
  const y = (value: number) => M.top + PLOT_H - (PLOT_H * value) / max;
  return (
    <Scroller label={`${ariaLabel} (rolar na horizontal)`}>
      <svg aria-label={ariaLabel} className="block h-auto w-full" data-testid="chart-line" role="img" viewBox={`0 0 ${W} ${H}`}>
        <Axis format={format} max={max} />
        {series.map((s, si) => (
          <g key={s.key}>
            <polyline fill="none" points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} stroke={colorOf(si)} strokeLinejoin="round" strokeWidth={2} />
            {s.values.map((v, i) => (
              <Marker color={colorOf(si)} key={i} shape={si} x={x(i)} y={y(v)}>
                <title>{`${s.name}, ${labels[i]}: ${format(v)}`}</title>
              </Marker>
            ))}
          </g>
        ))}
        <XLabels labels={labels} step={x} />
      </svg>
    </Scroller>
  );
}

interface BarProps {
  labels: string[];
  series: ChartSeries[];
  format: (n: number) => string;
  axisFormat?: (n: number) => string;
  ariaLabel: string;
  mode: "stacked" | "grouped";
}

export function BarChart({ labels, series, format, axisFormat, ariaLabel, mode }: BarProps) {
  const totals = labels.map((_, i) => series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const top = mode === "stacked" ? Math.max(0, ...totals) : Math.max(0, ...series.flatMap((s) => s.values));
  const max = niceMax(top);
  const band = PLOT_W / Math.max(1, labels.length);
  const barArea = band * 0.7;
  const offset = (band - barArea) / 2;
  const h = (value: number) => (PLOT_H * value) / max;
  const centerX = (i: number) => M.left + band * i + band / 2;

  const rect = (s: ChartSeries, si: number, i: number, xPos: number, width: number, yTop: number, height: number) => {
    const value = s.values[i] ?? 0;
    const title = `${s.name}, ${labels[i]}: ${format(value)}`;
    const body = (
      <rect
        fill={colorOf(si)}
        height={Math.max(0, height)}
        opacity={s.href && s.active === false ? 0.45 : 1}
        rx={2}
        stroke={s.active ? "rgb(var(--color-fg))" : "none"}
        strokeWidth={s.active ? 2 : 0}
        width={Math.max(1, width)}
        x={xPos}
        y={yTop}
      >
        <title>{title}</title>
      </rect>
    );
    if (!s.href || value <= 0) return <g key={`${s.key}-${i}`}>{body}</g>;
    return (
      <Link aria-label={`${s.active ? "Tirar o filtro" : "Filtrar"} ${s.name}. ${title}`} data-testid="chart-bar-link" href={s.href} key={`${s.key}-${i}`} scroll={false}>
        {body}
      </Link>
    );
  };

  return (
    <Scroller label={`${ariaLabel} (rolar na horizontal)`}>
      <svg aria-label={ariaLabel} className="block h-auto w-full" data-testid="chart-bars" role="group" viewBox={`0 0 ${W} ${H}`}>
        <Axis format={axisFormat ?? format} max={max} />
        {labels.map((_, i) => {
          if (mode === "grouped") {
            const w = barArea / series.length;
            return series.map((s, si) => rect(s, si, i, M.left + band * i + offset + w * si, w - 2, M.top + PLOT_H - h(s.values[i] ?? 0), h(s.values[i] ?? 0)));
          }
          let acc = 0;
          return series.map((s, si) => {
            const value = s.values[i] ?? 0;
            const yTop = M.top + PLOT_H - h(acc + value);
            acc += value;
            return rect(s, si, i, centerX(i) - barArea / 2, barArea, yTop, h(value) - (value > 0 ? 1 : 0));
          });
        })}
        <XLabels labels={labels} step={centerX} />
      </svg>
    </Scroller>
  );
}

export interface HBarRow {
  key: string;
  label: string;
  /** Valor que dá o comprimento da barra. */
  value: number;
  /** Texto do valor à direita. */
  valueLabel: string;
  href?: string;
  active?: boolean;
  /** Texto extra pequeno sob o rótulo. */
  note?: string;
}

export function HBarList({ rows, ariaLabel, colorIndex = 0, testId = "chart-hbars" }: { rows: HBarRow[]; ariaLabel: string; colorIndex?: number; testId?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul aria-label={ariaLabel} className="flex flex-col gap-1" data-testid={testId}>
      {rows.map((row) => {
        const inner = (
          <>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-body text-body-sm text-on-surface">{row.label}</span>
              {row.note ? <span className="truncate font-body text-body-sm text-on-surface-variant">{row.note}</span> : null}
              <span aria-hidden="true" className="mt-1 block h-2 rounded-sm bg-surface-container-low">
                <span className="block h-2 rounded-sm" style={{ width: `${Math.max(2, (row.value / max) * 100)}%`, background: colorOf(colorIndex), outline: row.active ? "2px solid rgb(var(--color-fg))" : undefined }} />
              </span>
            </span>
            <span className="shrink-0 font-label text-label-md tabular-nums text-on-surface">{row.valueLabel}</span>
            {row.href ? <span className="sr-only">{row.active ? ". Clique para tirar o filtro." : ". Clique para filtrar."}</span> : null}
          </>
        );
        const base = "flex min-h-11 items-center gap-3 rounded-lg px-2 py-1";
        return (
          <li key={row.key}>
            {row.href ? (
              <Link
                                className={`${base} hover:bg-surface-container-low focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${row.active ? "bg-surface-container-low" : ""}`}
                data-testid="chart-hbar-link"
                href={row.href}
                scroll={false}
              >
                {inner}
              </Link>
            ) : (
              <div className={base}>{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface FunnelRow {
  key: string;
  label: string;
  count: number;
  ofPrevious: number | null;
  ofFirst: number | null;
}

export function Funnel({ rows, ariaLabel }: { rows: FunnelRow[]; ariaLabel: string }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <ol aria-label={ariaLabel} className="flex flex-col gap-2" data-testid="chart-funnel">
      {rows.map((row, i) => (
        <li className="flex flex-col gap-1" key={row.key}>
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-body text-body-sm text-on-surface">{row.label}</span>
            <span className="font-label text-label-md tabular-nums text-on-surface">
              {row.count}
              {i > 0 && row.ofPrevious !== null ? <span className="ml-2 font-body text-body-sm text-on-surface-variant">{row.ofPrevious}% da etapa anterior</span> : null}
            </span>
          </div>
          <span aria-hidden="true" className="block h-3 rounded-sm bg-surface-container-low">
            <span className="block h-3 rounded-sm" style={{ width: `${row.count === 0 ? 0 : Math.max(2, (row.count / max) * 100)}%`, background: colorOf(0) }} />
          </span>
        </li>
      ))}
    </ol>
  );
}
