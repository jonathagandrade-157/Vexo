import Link from "next/link";

import { Icon } from "@/components/ui/icon";
import {
  CHANNEL_FILTERS,
  CHANNEL_FILTER_LABELS,
  clearedFilters,
  crossFilterHref,
  filtersToSearchParams,
  hasCrossFilters,
  PERIOD_LABELS,
  PERIOD_PRESETS,
  STATUS_FILTERS,
  STATUS_FILTER_LABELS,
  type CrossDimension,
  type MetricsFilters,
} from "@/features/master/metrics/filters";
import type { OptionItem } from "@/features/master/metrics/data";

/**
 * JON-266 G — barra de filtros do painel de métricas (fica fixa no topo da tela).
 * É um formulário GET comum: o recorte inteiro vai para a URL, funciona sem JavaScript e o link compartilha o mesmo painel.
 * Abaixo dela, as pílulas "Filtro: Moda ×" mostram o que o clique nos gráficos ligou; clicar na pílula tira o filtro.
 */

const FIELD = "min-h-11 w-full min-w-0 rounded-lg border border-outline bg-field px-3 font-body text-body-md text-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";
const LABEL = "flex min-w-0 flex-col gap-1 font-label text-label-sm text-on-surface-variant";

export function FilterBar({
  filters,
  plans,
  segments,
  stores,
  search,
}: {
  filters: MetricsFilters;
  plans: OptionItem[];
  segments: string[];
  stores: OptionItem[];
  search: string;
}) {
  const term = search.trim().toLowerCase();
  const visibleStores = stores.filter((s) => s.id === filters.store || !term || s.name.toLowerCase().includes(term));
  const planName = plans.find((p) => p.id === filters.plan)?.name ?? filters.plan;
  const storeName = stores.find((s) => s.id === filters.store)?.name ?? filters.store;
  const pills: Array<{ dimension: CrossDimension; label: string; value: string }> = [];
  if (filters.plan) pills.push({ dimension: "plan", label: `Plano: ${planName}`, value: filters.plan });
  if (filters.status) pills.push({ dimension: "status", label: `Situação: ${STATUS_FILTER_LABELS[filters.status]}`, value: filters.status });
  if (filters.segment) pills.push({ dimension: "segment", label: `Segmento: ${filters.segment}`, value: filters.segment });
  if (filters.channel) pills.push({ dimension: "channel", label: `Canal: ${CHANNEL_FILTER_LABELS[filters.channel]}`, value: filters.channel });
  if (filters.store) pills.push({ dimension: "store", label: `Loja: ${storeName}`, value: filters.store });
  const clearHref = (() => {
    const query = filtersToSearchParams(clearedFilters(filters)).toString();
    return query ? `/master/metricas?${query}` : "/master/metricas";
  })();

  return (
    <div className="z-20 -mx-1 lg:sticky lg:top-0 border-b border-line bg-panel/95 px-1 py-3 backdrop-blur-sm" data-testid="metrics-filter-bar">
      <form action="/master/metricas" className="grid grid-cols-2 items-end gap-3 md:grid-cols-4 xl:grid-cols-5" method="get" role="search" aria-label="Filtros do painel de métricas">
        <label className={LABEL}>
          Período
          <select className={FIELD} data-testid="filter-period" defaultValue={filters.period} name="periodo">
            {PERIOD_PRESETS.map((p) => (
              <option key={p} value={p}>
                {PERIOD_LABELS[p]}
              </option>
            ))}
          </select>
        </label>
        <label className={LABEL}>
          De (personalizado)
          <input className={FIELD} data-testid="filter-from" defaultValue={filters.from ?? ""} name="de" type="date" />
        </label>
        <label className={LABEL}>
          Até (personalizado)
          <input className={FIELD} data-testid="filter-to" defaultValue={filters.to ?? ""} name="ate" type="date" />
        </label>
        <label className={LABEL}>
          Plano
          <select className={FIELD} data-testid="filter-plan" defaultValue={filters.plan ?? ""} name="plano">
            <option value="">Todos</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className={LABEL}>
          Situação da assinatura
          <select className={FIELD} data-testid="filter-status" defaultValue={filters.status ?? ""} name="situacao">
            <option value="">Todas</option>
            {STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>
                {STATUS_FILTER_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
        <label className={LABEL}>
          Segmento
          <select className={FIELD} data-testid="filter-segment" defaultValue={filters.segment ?? ""} name="segmento">
            <option value="">Todos</option>
            {segments.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className={LABEL}>
          Canal
          <select className={FIELD} data-testid="filter-channel" defaultValue={filters.channel ?? ""} name="canal">
            <option value="">Todos</option>
            {CHANNEL_FILTERS.map((c) => (
              <option key={c} value={c}>
                {CHANNEL_FILTER_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <div className="col-span-2 flex min-w-0 gap-2 md:col-span-2 xl:col-span-2">
          <label className={`${LABEL} flex-1`}>
            Buscar loja
            <input className={FIELD} data-testid="filter-store-search" defaultValue={search} name="busca" placeholder="Nome da loja" type="search" />
          </label>
          <label className={`${LABEL} flex-1`}>
            Loja
            <select className={FIELD} data-testid="filter-store" defaultValue={filters.store ?? ""} name="loja">
              <option value="">Todas</option>
              {visibleStores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="col-span-2 flex items-center gap-3 md:col-span-2 xl:col-span-2">
          <button className="min-h-11 rounded-lg bg-accent px-4 font-label text-label-md font-semibold text-on-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus" data-testid="filter-apply" type="submit">
            Aplicar
          </button>
          <Link className="inline-flex min-h-11 items-center font-label text-label-md text-on-surface underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus" data-testid="filter-clear" href={clearHref}>
            Limpar filtros
          </Link>
        </div>
      </form>
      {hasCrossFilters(filters) ? (
        <ul aria-label="Filtros ligados" className="mt-3 flex flex-wrap gap-2" data-testid="filter-pills">
          {pills.map((pill) => (
            <li key={pill.dimension}>
              <Link
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-surface-container-low px-3 font-label text-label-md text-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                data-testid="filter-pill"
                href={crossFilterHref(filters, pill.dimension, pill.value)}
              >
                Filtro: {pill.label.split(": ").slice(1).join(": ")}
                <span className="sr-only">. Clique para tirar o filtro.</span>
                <Icon name="close" size={14} />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
