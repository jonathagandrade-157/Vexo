import Link from "next/link";

import { MasterFilterChip, MasterReturnFocus, MasterSearchForm } from "@/components/master/list-controls";
import { TenantRow } from "@/components/master/tenant-row";
import { buildMasterListHref, tenantDetailHref, type MasterListParams, type MasterListPath } from "@/features/master/list-nav";
import type { MasterTenantRow } from "@/features/master/tenants-data";
import { Icon } from "@/components/ui/icon";

export interface MasterListFilter {
  /** Parâmetro da URL que o filtro usa (`status`/`plano`/`assinatura`/`ordem` em Lojas, `trial` em Trials). */
  param: "status" | "trial" | "plano" | "assinatura" | "ordem";
  /** Nome do grupo, lido pelo leitor de tela e mostrado antes das opções. */
  label: string;
  options: ReadonlyArray<{ key: string | undefined; label: string }>;
  active: string | undefined;
}

/**
 * JON-197 — listagem compartilhada por `/master/lojas` e `/master/trials`.
 * Filtros e busca ficam sempre visíveis; só o bloco de resultados troca,
 * com transição curta (`master-results-in`, removida com movimento
 * reduzido). Cada linha leva ao detalhe com o caminho de volta, para
 * preservar filtros, rolagem e foco.
 *
 * JON-266 D — vários grupos de filtro (situação, plano, assinatura, ordem). O estado inteiro vive na URL (`params`): trocar um
 * grupo preserva os outros e a busca, e volta à página 1. `showMrr` só é verdadeiro para MASTER.
 */
export function TenantListView({
  base,
  title,
  summary,
  filters,
  params,
  page,
  pageCount,
  tenants,
  canManage,
  showMrr,
  notice,
  emptyText,
}: {
  base: MasterListPath;
  title: string;
  summary: string;
  filters: MasterListFilter[];
  /** Estado atual da lista (filtros, busca), exatamente como está na URL. */
  params: Omit<MasterListParams, "page">;
  page: number;
  pageCount: number;
  tenants: MasterTenantRow[];
  canManage: boolean;
  showMrr: boolean;
  notice?: string;
  emptyText: string;
}) {
  const current = buildMasterListHref(base, { ...params, page });
  const hasFilters = Object.values(params).some(Boolean);
  const { q, ...filterParams } = params;
  const hidden = Object.fromEntries(Object.entries(filterParams)) as Record<string, string | undefined>;

  return (
    <div className="flex flex-col gap-8">
      <MasterReturnFocus />
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">{title}</h1>
        <p className="mt-1 font-body text-body-md text-on-surface-variant" data-testid="master-list-summary">
          {summary}
        </p>
        {notice ? (
          <p className="mt-1 font-body text-body-sm text-warning" data-testid="master-list-notice">
            {notice}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-4">
        {filters.map((filter, index) => (
          <div aria-label={filter.label} className="flex flex-wrap items-center gap-2" key={filter.param} role="group">
            <span className="mr-1 font-label text-label-md text-on-surface-variant">{filter.label}</span>
            {filter.options.map((option) => (
              <MasterFilterChip
                active={option.key === filter.active}
                href={buildMasterListHref(base, { ...params, [filter.param]: option.key })}
                key={option.key ?? "all"}
                testId={index === 0 ? `master-filter-${option.key ?? "all"}` : `master-filter-${filter.param}-${option.key ?? "all"}`}
              >
                {option.label}
              </MasterFilterChip>
            ))}
          </div>
        ))}
        <MasterSearchForm action={base} clearHref={hasFilters ? base : null} defaultValue={q ?? ""} hidden={hidden} key={JSON.stringify(params)} />
      </div>

      {/* A chave muda com o filtro/busca/página: o bloco remonta e a transição curta roda. */}
      <div className="master-results-in flex flex-col gap-4" data-testid="master-results" key={current}>
        {tenants.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest px-6 py-20 text-center">
            <Icon name="storefront" size={32} className="text-on-surface-variant opacity-60" />
            <p className="font-body text-body-md text-on-surface-variant">{hasFilters ? "Nenhuma loja corresponde aos filtros atuais." : emptyText}</p>
          </div>
        ) : (
          <>
            <div className="overflow-hidden rounded-xl border border-surface-container-highest bg-surface-container-lowest">
              <div className="hidden grid-cols-12 gap-4 border-b border-surface-container-highest bg-surface-container-low/50 px-6 py-4 sm:grid">
                <div className="col-span-3 font-label text-label-sm text-on-surface-variant">Loja</div>
                <div className={`${showMrr ? "col-span-2" : "col-span-3"} font-label text-label-sm text-on-surface-variant`}>Proprietário</div>
                <div className="col-span-2 font-label text-label-sm text-on-surface-variant">Plano / Trial</div>
                {showMrr ? <div className="col-span-1 text-right font-label text-label-sm text-on-surface-variant">MRR</div> : null}
                <div className="col-span-1 text-center font-label text-label-sm text-on-surface-variant">Status</div>
                <div className="col-span-3 text-right font-label text-label-sm text-on-surface-variant">Ações</div>
              </div>
              <div className="divide-y divide-surface-container-highest/50">
                {tenants.map((tenant) => (
                  <TenantRow canManage={canManage} detailHref={tenantDetailHref(tenant.id, current)} key={tenant.id} showMrr={showMrr} tenant={tenant} />
                ))}
              </div>
            </div>

            {pageCount > 1 ? (
              <div className="flex items-center justify-between">
                <Link
                  aria-disabled={page <= 1}
                  className={`rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-sm text-on-surface-variant transition-colors ${
                    page <= 1 ? "pointer-events-none opacity-40" : "hover:border-tertiary/50"
                  }`}
                  href={buildMasterListHref(base, { ...params, page: page - 1 })}
                >
                  ← Anterior
                </Link>
                <span className="font-body text-body-sm text-on-surface-variant">
                  Página {page} de {pageCount}
                </span>
                <Link
                  aria-disabled={page >= pageCount}
                  className={`rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-sm text-on-surface-variant transition-colors ${
                    page >= pageCount ? "pointer-events-none opacity-40" : "hover:border-tertiary/50"
                  }`}
                  href={buildMasterListHref(base, { ...params, page: page + 1 })}
                >
                  Próxima →
                </Link>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
