import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { FilterBar } from "@/components/master/metrics/filter-bar";
import { MetricsDashboard } from "@/components/master/metrics/dashboard";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { loadMetricsReport } from "@/features/master/metrics/data";
import { parseMetricsFilters } from "@/features/master/metrics/filters";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Métricas — Only Seller Master" };

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * JON-266 G — painel de métricas do MASTER, no estilo de um painel de BI: filtros na URL, filtro cruzado pelo clique nos
 * gráficos, "Ver como tabela" e CSV em cada gráfico. Só MASTER: o suporte não vê receita, então volta para a visão geral
 * (o botão também só aparece para MASTER). Leitura pela RLS do usuário logado, sem chave de serviço e sem migration.
 */
export default async function MasterMetricsPage({ searchParams }: PageProps) {
  const admin = await getCurrentPlatformAdmin();
  // O layout já manda embora quem não é da plataforma; este retorno evita consultar receita com outra sessão.
  if (!admin) return null;
  if (admin.role !== "MASTER") redirect("/master");

  const raw = await searchParams;
  const { filters, notice } = parseMetricsFilters(raw);
  const search = (Array.isArray(raw.busca) ? raw.busca[0] : raw.busca)?.slice(0, 100) ?? "";
  const report = await loadMetricsReport(filters);

  return (
    <div className="metrics-scope flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-headline text-headline-md text-on-surface">Métricas da plataforma</h1>
          <p className="mt-1 font-body text-body-md text-on-surface-variant">Atualizado em {formatBrasilia(report.generatedAt, "dateTime")}. Só leitura, só dados que já estão no banco.</p>
        </div>
        <Link className="font-label text-label-md text-on-surface underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus" href="/master">
          Voltar à visão geral
        </Link>
      </div>
      <FilterBar filters={filters} plans={report.options.plans} search={search} segments={report.options.segments} stores={report.options.stores} />
      {notice ? (
        <p className="rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 font-body text-body-sm text-on-surface" data-testid="metrics-notice" role="status">
          {notice}
        </p>
      ) : null}
      <MetricsDashboard report={report} />
    </div>
  );
}
